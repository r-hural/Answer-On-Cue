"""Import of ready-made questions and answers: a preview that stores nothing, then the import,
which stores the set as a Q&A document and starts the questions.import job (AI key points only).
"""

import hashlib
import json
import math
from dataclasses import dataclass, field

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings
from app.features.chapters import service as chapters
from app.features.costs import estimates
from app.features.costs.estimates import VOICE_CHARS_PER_SECOND
from app.features.costs.schemas import JobEstimate
from app.features.costs.spending import JOB_OVER_BUDGET, money
from app.features.jobs import service as jobs
from app.features.jobs.models import AiJob
from app.features.languages.service import profile_for_subject
from app.features.library import service as library
from app.features.library.models import Chapter, Document, DocumentVersion, SourcePassage
from app.features.library.service import QA_KIND
from app.features.providers.base import TextGenerator
from app.features.providers.types import Message, Provenance, ProviderError
from app.features.qa_import.parser import (
    QA_EXTENSIONS,
    ParsedFile,
    ParsedRow,
    QaFileError,
    parse,
    question_key,
    topic_key,
)
from app.features.qa_import.prompts import (
    QA_IMPORT_PROMPT_VERSION,
    ImportedBatch,
    ImportedRubric,
    import_message,
    import_system,
)
from app.features.qa_import.schemas import QaImportStarted, QaPreview, QaRowOut, QaTopicOut
from app.features.questions.models import QuestionFamily, QuestionVersion, RubricVersion
from app.features.questions.schemas import EssentialPoint, Rubric
from app.features.questions.service import DIFFICULTIES, LIVE_STATUSES
from app.features.questions.validation import DURATIONS, POINTS_MAX, normalize_weights
from app.features.topics.models import Topic, TopicPassage
from app.features.topics.service import TITLE_LIMIT, operation_id, qa_only_topic_ids

IMPORT_KIND = "questions.import"
BATCH_SIZE = 8
MAX_OUTPUT_TOKENS = 8000
SHORT_ANSWER_CHARS = 360  # 30 seconds at 12 characters per second
PREP_SECONDS = {"short": 10, "open": 30}
PREVIEW_QUESTION_CHARS = 400
PREVIEW_ANSWER_CHARS = 300

IMPORT_RUNNING = "Questions are already being imported into this subject. Wait for that to finish."
NOTHING_TO_IMPORT = "Nothing to import: every row has a problem or is already in the question bank."
IMPORT_CHANGED = "The file or the question bank changed since the check. Look at the new summary."
IMPORT_FALLBACK_NOTE = (
    "Imported without AI key points: the whole answer counts as one key point. "
    "Edit the key points, or mark the question as checked."
)

FILE_ERROR_STATUS = {"unsupported": 415, "too_large": 413}


@dataclass
class TopicGroup:
    title: str  # the existing topic's title, or the first spelling in the file
    existing_id: int | None
    rows: list[int] = field(default_factory=list)


@dataclass
class Plan:
    """Everything the preview shows and the import stores; computed without a single write."""

    filename: str
    extension: str
    sha256: str
    parsed: ParsedFile
    title: str
    chapter_id: int | None  # an existing chapter, or None for a new one (or no default yet)
    chapter_name: str | None  # the name of a chapter the import would create
    statuses: dict[int, QaRowOut]
    groups: dict[str, TopicGroup]  # by topic key, in file order
    topic_of_row: dict[int, str]  # row -> topic key
    batches: list[list[ParsedRow]]
    estimate: JobEstimate
    fingerprint: str

    @property
    def importable(self) -> list[ParsedRow]:
        return [row for batch in self.batches for row in batch]


def _parse(filename: str, data: bytes) -> tuple[str, ParsedFile]:
    extension = library._file_extension(filename)
    try:
        return extension, parse(data, extension)
    except QaFileError as error:
        raise HTTPException(FILE_ERROR_STATUS.get(error.code, 422), error.message) from None


def _peek_chapter(
    session: Session, subject_id: int, chapter_id: int | None, chapter_name: str | None
) -> tuple[int | None, str | None]:
    """The chapter the import goes to, as resolve_upload_chapter would pick it, never created:
    (id, None) for an existing chapter, (None, name) for a new one."""
    name = (chapter_name or "").strip() or None
    if chapter_id is not None and name is not None:
        raise HTTPException(422, chapters.MOVE_TARGET)
    if chapter_id is not None:
        return chapters.subject_chapter(session, subject_id, chapter_id).id, None
    if name is not None:
        name = chapters._clean_name(name)
        existing = chapters._named(session, subject_id, name)
        return (existing.id, None) if existing is not None else (None, name)
    default = session.scalar(
        select(Chapter.id).where(Chapter.subject_id == subject_id, Chapter.is_default.is_(True))
    )
    return default, None


def bank_keys(session: Session, subject_id: int) -> set[str]:
    """The keys of the subject's live questions (active or needs review)."""
    texts = session.scalars(
        select(QuestionVersion.text)
        .join(QuestionFamily, QuestionFamily.id == QuestionVersion.family_id)
        .where(QuestionFamily.subject_id == subject_id, QuestionVersion.status.in_(LIVE_STATUSES))
    )
    return {question_key(text) for text in texts}


def reusable_topics(
    session: Session, subject_id: int, chapter_id: int | None, keys: set[str]
) -> dict[str, Topic]:
    """For each topic key, the active topic of the chapter with that name that holds only Q&A
    material (the lowest ordinal wins); a topic with any book passage or none is not reused."""
    if chapter_id is None or not keys:
        return {}
    candidates = [
        topic
        for topic in session.scalars(
            select(Topic)
            .where(
                Topic.subject_id == subject_id,
                Topic.chapter_id == chapter_id,
                Topic.status == "active",
            )
            .order_by(Topic.ordinal, Topic.id)
        )
        if topic_key(topic.title) in keys
    ]
    qa_only = qa_only_topic_ids(session, [t.id for t in candidates])
    found: dict[str, Topic] = {}
    for topic in candidates:
        if topic.id in qa_only:
            found.setdefault(topic_key(topic.title), topic)
    return found


def _row_out(row: ParsedRow, status: str, **extra) -> QaRowOut:
    return QaRowOut(
        row=row.row,
        question=row.question[:PREVIEW_QUESTION_CHARS],
        answer=row.answer[:PREVIEW_ANSWER_CHARS],
        answer_chars=len(row.answer),
        topic=row.topic,
        status=status,
        problems=list(row.problems),
        **extra,
    )


def batch_chars(rows: list[ParsedRow]) -> int:
    return sum(len(row.question) + len(row.answer) for row in rows)


def estimate_params(batches: list[list[ParsedRow]]) -> dict:
    return {"batches": [{"chars": batch_chars(b), "count": len(b)} for b in batches]}


def _plan(
    session: Session,
    settings: Settings,
    subject_id: int,
    filename: str,
    data: bytes,
    title: str | None,
    chapter_id: int | None,
    chapter_name: str | None,
) -> Plan:
    library.get_subject(session, subject_id)
    extension, parsed = _parse(filename, data)
    title = (title or "").strip()[:300] or library._default_title(filename)
    target_id, new_chapter = _peek_chapter(session, subject_id, chapter_id, chapter_name)

    bank = bank_keys(session, subject_id)
    seen: dict[str, int] = {}
    statuses: dict[int, QaRowOut] = {}
    importable: list[ParsedRow] = []
    for row in parsed.rows:
        key = question_key(row.question)
        if row.problems:
            statuses[row.row] = _row_out(row, "problem")
        elif key in seen:
            statuses[row.row] = _row_out(row, "duplicate", duplicate_of_row=seen[key])
        elif key in bank:
            statuses[row.row] = _row_out(row, "duplicate", duplicate_in_bank=True)
        else:
            seen[key] = row.row
            statuses[row.row] = _row_out(row, "ok")
            importable.append(row)

    default_topic = title[:TITLE_LIMIT].strip() or title[:TITLE_LIMIT]
    titles = {row.row: (row.topic or default_topic) for row in importable}
    topic_of_row = {number: topic_key(text) for number, text in titles.items()}
    existing = reusable_topics(session, subject_id, target_id, set(topic_of_row.values()))
    groups: dict[str, TopicGroup] = {}
    for row in importable:
        key = topic_of_row[row.row]
        if key not in groups:
            found = existing.get(key)
            groups[key] = TopicGroup(
                title=found.title if found is not None else " ".join(titles[row.row].split()),
                existing_id=found.id if found is not None else None,
            )
        groups[key].rows.append(row.row)

    batches = [importable[i : i + BATCH_SIZE] for i in range(0, len(importable), BATCH_SIZE)]
    estimate = estimates.estimate_job(
        session,
        settings,
        IMPORT_KIND,
        estimate_params(batches),
        chars_per_token=estimates._subject_chars_per_token(session, subject_id),
    )
    fingerprint = hashlib.sha256(
        json.dumps(
            {
                "file": hashlib.sha256(data).hexdigest(),
                "title": title,
                "chapter": [target_id, new_chapter],
                "rows": [
                    [r.row, r.status, r.duplicate_of_row, r.duplicate_in_bank]
                    for r in statuses.values()
                ],
                "topics": [[g.title, g.existing_id, g.rows] for g in groups.values()],
            },
            sort_keys=True,
            ensure_ascii=False,
        ).encode()
    ).hexdigest()[:16]
    return Plan(
        filename=filename,
        extension=extension,
        sha256=hashlib.sha256(data).hexdigest(),
        parsed=parsed,
        title=title,
        chapter_id=target_id,
        chapter_name=new_chapter,
        statuses=statuses,
        groups=groups,
        topic_of_row=topic_of_row,
        batches=batches,
        estimate=estimate,
        fingerprint=fingerprint,
    )


def preview_out(plan: Plan) -> QaPreview:
    return QaPreview(
        filename=plan.filename,
        format=plan.parsed.format,
        title=plan.title,
        rows_total=len(plan.parsed.rows),
        importable=len(plan.importable),
        rows=list(plan.statuses.values()),
        topics=[
            QaTopicOut(title=g.title, new=g.existing_id is None, questions=len(g.rows))
            for g in plan.groups.values()
        ],
        ignored_columns=plan.parsed.ignored_columns,
        ignored_lines=plan.parsed.ignored_lines,
        estimate=plan.estimate,
        fingerprint=plan.fingerprint,
    )


def preview(
    session: Session,
    settings: Settings,
    subject_id: int,
    filename: str,
    data: bytes,
    title: str | None,
    chapter_id: int | None,
    chapter_name: str | None,
) -> QaPreview:
    """Parses and reads only: nothing is stored, created or paid."""
    return preview_out(
        _plan(session, settings, subject_id, filename, data, title, chapter_id, chapter_name)
    )


# --- import ------------------------------------------------------------------------------


def _refuse_over_budget(settings: Settings, estimate: JobEstimate) -> None:
    """Checked before anything is stored (jobs.schedule checks again once the job exists)."""
    if not settings.spending_ceiling_usd or estimate.fits:
        return
    message = JOB_OVER_BUDGET.format(
        usd=money(estimate.usd),
        left=money(estimate.month.remaining_usd or 0.0),
        ceiling=money(estimate.month.ceiling_usd),
    )
    raise HTTPException(409, {"message": message, "estimate": estimate.model_dump(mode="json")})


def _extracted_text(rows: list[ParsedRow]) -> tuple[str, list[int]]:
    """Each row as "Q <row>. <question>" and its answer on the next line, rows apart by a
    blank line; returns the text and where each answer starts."""
    parts: list[str] = []
    starts: list[int] = []
    offset = 0
    for row in rows:
        if parts:
            parts.append("\n\n")
            offset += 2
        head = f"Q {row.row}. {row.question}\n"
        starts.append(offset + len(head))
        parts.append(head + row.answer)
        offset += len(head) + len(row.answer)
    return "".join(parts), starts


def _store(
    session: Session,
    settings: Settings,
    subject_id: int,
    plan: Plan,
    data: bytes,
    chapter_id: int | None,
    chapter_name: str | None,
    stored: list[int],
) -> tuple[AiJob, Document]:
    """The document, its version and passages, the topics and links, the file and the job;
    the job's commit stores them all. `stored` receives the document id once it has one."""
    target = chapters.resolve_upload_chapter(session, subject_id, chapter_id, chapter_name)
    document = Document(subject_id=subject_id, title=plan.title, chapter_id=target, kind=QA_KIND)
    session.add(document)
    session.flush()
    stored.append(document.id)
    rows = plan.importable
    extracted, starts = _extracted_text(rows)
    version = DocumentVersion(
        document_id=document.id,
        version=1,
        filename=plan.filename[:255],
        stored_path=f"documents/subject-{subject_id}/document-{document.id}/v1{plan.extension}",
        mime=QA_EXTENSIONS[plan.extension],
        size_bytes=len(data),
        sha256=plan.sha256,
        status="imported",
        error_message=None,
        extracted_text=extracted,
        char_count=len(extracted),
        page_count=None,
    )
    for ordinal, (row, start) in enumerate(zip(rows, starts, strict=True)):
        version.passages.append(
            SourcePassage(
                ordinal=ordinal,
                heading=row.question,
                locator=f"Q {row.row}",
                text=row.answer,
                char_start=start,
                char_end=start + len(row.answer),
            )
        )
    session.add(version)
    session.flush()
    passage_of = {row.row: p.id for row, p in zip(rows, version.passages, strict=True)}

    # Reuse is decided again here, in the chapter the import really goes to.
    existing = reusable_topics(session, subject_id, target, set(plan.groups))
    ordinal = session.scalar(
        select(func.coalesce(func.max(Topic.ordinal), -1)).where(Topic.subject_id == subject_id)
    )
    topic_of_key: dict[str, int] = {}
    for key, group in plan.groups.items():
        topic = existing.get(key)
        if topic is None:
            ordinal += 1
            topic = Topic(
                subject_id=subject_id,
                title=group.title[:TITLE_LIMIT],
                description=None,
                ordinal=ordinal,
                origin="imported",
                status="active",
                chapter_id=target,
            )
            session.add(topic)
            session.flush()
        topic_of_key[key] = topic.id
        for number in group.rows:
            session.add(TopicPassage(topic_id=topic.id, passage_id=passage_of[number]))
    session.flush()

    skipped = []
    for out in plan.statuses.values():
        if out.status == "problem":
            skipped.append({"row": out.row, "reason": "problem"})
        elif out.status == "duplicate":
            reason = "duplicate_bank" if out.duplicate_in_bank else "duplicate_file"
            skipped.append({"row": out.row, "reason": reason})
    params = {
        "subject_id": subject_id,
        "document_id": document.id,
        "document_version_id": version.id,
        "chapter_id": target,
        "rows_total": len(plan.parsed.rows),
        "batches": [
            {
                "items": [
                    {
                        "row": row.row,
                        "passage_id": passage_of[row.row],
                        "topic_id": topic_of_key[plan.topic_of_row[row.row]],
                    }
                    for row in batch
                ],
                "chars": batch_chars(batch),
                "count": len(batch),
            }
            for batch in plan.batches
        ],
        "skipped": skipped,
    }
    library.write_file(settings, version.stored_path, data)
    job = jobs.create_job(
        session,
        IMPORT_KIND,
        subject_id,
        params,
        steps_total=len(plan.batches),
        document_version_id=version.id,
    )
    return job, document


def start_import(
    session: Session,
    settings: Settings,
    subject_id: int,
    filename: str,
    data: bytes,
    title: str | None,
    chapter_id: int | None,
    chapter_name: str | None,
    fingerprint: str,
) -> tuple[AiJob, QaImportStarted]:
    """Checks in order (subject, file, chapter, fingerprint, something to import, no live
    import, the spending ceiling), then stores the set and creates the job."""
    plan = _plan(session, settings, subject_id, filename, data, title, chapter_id, chapter_name)
    if fingerprint != plan.fingerprint:
        fresh = preview_out(plan).model_dump(mode="json")
        raise HTTPException(409, {"message": IMPORT_CHANGED, "preview": fresh})
    if not plan.importable:
        raise HTTPException(422, NOTHING_TO_IMPORT)
    if jobs.find_live_job(session, IMPORT_KIND, subject_id=subject_id) is not None:
        raise HTTPException(409, IMPORT_RUNNING)
    _refuse_over_budget(settings, plan.estimate)
    stored: list[int] = []
    try:
        job, document = _store(
            session, settings, subject_id, plan, data, chapter_id, chapter_name, stored
        )
    except BaseException:
        session.rollback()
        for document_id in stored:
            library._remove_document_folder(settings, subject_id, document_id)
        raise
    session.refresh(document)
    return job, QaImportStarted(
        job_id=job.id,
        document=library.document_out(session, document),
        imported=len(plan.importable),
        skipped=len(plan.statuses) - len(plan.importable),
    )


# --- the job -----------------------------------------------------------------------------


def _times(answer: str) -> tuple[str, int, int]:
    """Style, preparation and answer seconds from the answer's length: the answer read at
    12 characters a second, times 1.5, rounded up to 5 s and kept inside the style's range."""
    style = "short" if len(answer) <= SHORT_ANSWER_CHARS else "open"
    seconds = math.ceil(len(answer) / VOICE_CHARS_PER_SECOND * 1.5 / 5) * 5
    _, (low, high) = DURATIONS[style]
    return style, PREP_SECONDS[style], max(low, min(high, seconds))


def _usable(item: ImportedRubric | None) -> bool:
    if item is None or not 1 <= len(item.essential_points) <= POINTS_MAX:
        return False
    return all(
        point.text.strip() and math.isfinite(point.weight) and point.weight > 0
        for point in item.essential_points
    )


def _rubric(item: ImportedRubric | None, answer: str, passage_id: int) -> Rubric:
    """Code sets everything but the points' text, weight and alternatives and the
    misconceptions; without a usable item the whole answer is the one key point."""
    if item is None:
        points = [EssentialPoint(id="p1", text=answer, weight=1.0, passage_ids=[passage_id])]
        return Rubric(essential_points=points, model_answer=answer)
    weights = normalize_weights([p.weight for p in item.essential_points])
    points = [
        EssentialPoint(
            id=f"p{n}",
            text=point.text.strip(),
            weight=weight,
            alternatives=[a.strip() for a in point.alternatives if a.strip()],
            passage_ids=[passage_id],
            basis="source",
        )
        for n, (point, weight) in enumerate(
            zip(item.essential_points, weights, strict=True), start=1
        )
    ]
    misconceptions = [m.strip() for m in item.misconceptions if m.strip()]
    return Rubric(essential_points=points, misconceptions=misconceptions, model_answer=answer)


def _save(
    session: Session,
    job: AiJob,
    params: dict,
    entry: dict,
    passage: SourcePassage,
    item: ImportedRubric | None,
    provenance: Provenance | None,
) -> None:
    # A topic removed meanwhile still gets its question (as a split topic keeps its questions).
    topic = session.get(Topic, entry["topic_id"])
    family = QuestionFamily(
        subject_id=params["subject_id"], primary_topic_id=topic.id if topic else None
    )
    session.add(family)
    session.flush()
    style, prep, answer_s = _times(passage.text)
    difficulty = item.difficulty if item is not None else "recall"
    meta = {
        "origin": "imported",
        "imported": True,
        "import": {"document_id": params["document_id"], "row": entry["row"]},
        "prompt_version": QA_IMPORT_PROMPT_VERSION,
        "job_id": job.id,
    }
    if provenance is not None:
        meta.update(provenance.model_dump())
    version = QuestionVersion(
        family_id=family.id,
        version=1,
        text=passage.heading,
        style=style,
        difficulty=difficulty if difficulty in DIFFICULTIES else "recall",
        source_policy="materials",
        objective_id=None,
        secondary_topic_ids="[]",
        suggested_prep_s=prep,
        suggested_answer_s=answer_s,
        status="active" if item is not None else "needs_review",
        review_note=None if item is not None else IMPORT_FALLBACK_NOTE,
        provenance_json=json.dumps(meta, ensure_ascii=False),
    )
    session.add(version)
    session.flush()
    rubric = _rubric(item, passage.text, passage.id)
    session.add(RubricVersion(question_version_id=version.id, rubric_json=rubric.model_dump_json()))
    session.flush()


def import_step(session: Session, job: AiJob, index: int, generator: TextGenerator) -> dict:
    """One AI call for the batch's key points; every row is saved, with the fallback rubric
    when its item is missing or invalid. Only an invalid output is caught: any other provider
    error fails the job, which Resume continues from this batch."""
    params = jobs.load_params(job)
    entries = params["batches"][index]["items"]
    found = {
        p.id: p
        for p in session.scalars(
            select(SourcePassage).where(SourcePassage.id.in_([e["passage_id"] for e in entries]))
        )
    }
    bank = bank_keys(session, params["subject_id"])
    missing, duplicates, todo = [], [], []
    for entry in entries:
        passage = found.get(entry["passage_id"])
        if passage is None:
            missing.append(entry["row"])
        elif question_key(passage.heading or "") in bank:
            duplicates.append(entry["row"])  # added to the bank since the import started
        else:
            todo.append((entry, passage))

    items: dict[int, ImportedRubric] = {}
    provenance: Provenance | None = None
    if todo:
        profile = profile_for_subject(session, params["subject_id"])
        message = import_message(
            [(n, p.id, p.heading or "", p.text) for n, (_, p) in enumerate(todo)],
            profile=profile,
        )
        try:
            result = generator.generate_structured(
                IMPORT_KIND,
                import_system(profile=profile),
                [Message(role="user", content=message)],
                ImportedBatch,
                operation_id=operation_id(job, index),
                max_output_tokens=MAX_OUTPUT_TOKENS,
            )
        except ProviderError as error:
            if error.kind != "invalid_output":
                raise
        else:
            provenance = result.provenance
            for item in result.value.items:
                items.setdefault(item.index, item)

    saved, fallback = [], []
    for n, (entry, passage) in enumerate(todo):
        item = items.get(n)
        item = item if _usable(item) else None
        _save(session, job, params, entry, passage, item, provenance if item else None)
        saved.append(entry["row"])
        if item is None:
            fallback.append(entry["row"])
    return {
        "saved": len(saved),
        "needs_review": len(fallback),
        "saved_rows": saved,
        "fallback_rows": fallback,
        "duplicate_rows": duplicates,
        "missing_rows": missing,
    }


def import_summary(job: AiJob) -> dict:
    params = jobs.load_params(job)
    results = jobs.step_results(job)

    def rows(key: str) -> list[int]:
        return [row for result in results.values() for row in result.get(key, [])]

    skipped = params.get("skipped", [])
    pending = [
        item["row"]
        for index, batch in enumerate(params.get("batches", []))
        if index not in results
        for item in batch["items"]
    ]
    duplicates = rows("duplicate_rows") + [s["row"] for s in skipped if s["reason"] != "problem"]
    return {
        "rows_total": params.get("rows_total", 0),
        "saved": sum(r.get("saved", 0) for r in results.values()),
        "needs_review": sum(r.get("needs_review", 0) for r in results.values()),
        "fallback_rows": sorted(rows("fallback_rows")),
        "duplicate_rows": sorted(duplicates),
        "problem_rows": sorted(s["row"] for s in skipped if s["reason"] == "problem"),
        "missing_rows": sorted(rows("missing_rows")),
        "pending_rows": sorted(pending),
        "batches_total": job.steps_total,
        "batches_done": len(results),
    }


jobs.register_step_handler(IMPORT_KIND, import_step)
jobs.register_summarizer(IMPORT_KIND, import_summary)
