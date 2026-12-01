"""Shared builders for the Q&A import tests (no tests here)."""

import hashlib
import json
import re

from sqlalchemy.orm import Session

from app.features.library.models import Document, DocumentVersion, SourcePassage
from app.features.questions.models import QuestionFamily, QuestionVersion, RubricVersion
from app.features.topics.models import Topic, TopicPassage


def qa_csv(rows, header: str = "question;answer;topic") -> bytes:
    """Rows of cells joined by semicolons under the header; a cell with ; or a line break is
    quoted."""

    def cell(value) -> str:
        value = "" if value is None else str(value)
        if any(c in value for c in ';"\n'):
            return '"' + value.replace('"', '""') + '"'
        return value

    lines = [header, *(";".join(cell(c) for c in row) for row in rows)]
    return ("\n".join(lines) + "\n").encode()


def imported_question(
    session: Session,
    subject_id: int,
    *,
    question: str,
    answer: str,
    points: int = 1,
    status: str = "active",
    topic_title: str = "Zestaw",
) -> QuestionVersion:
    """What an import saves for one row: a qa document with one passage, an imported topic
    linked to it, and version 1 of the question citing the passage."""
    document = Document(subject_id=subject_id, title=topic_title, kind="qa")
    session.add(document)
    session.flush()
    text = f"Q 1. {question}\n{answer}"
    version = DocumentVersion(
        document_id=document.id,
        version=1,
        filename="zestaw.csv",
        stored_path=f"documents/subject-{subject_id}/document-{document.id}/v1.csv",
        mime="text/csv",
        size_bytes=len(text.encode()),
        sha256=hashlib.sha256(text.encode()).hexdigest(),
        status="imported",
        extracted_text=text,
        char_count=len(text),
    )
    session.add(version)
    session.flush()
    start = len(text) - len(answer)
    passage = SourcePassage(
        document_version_id=version.id,
        ordinal=0,
        heading=question,
        locator="Q 1",
        text=answer,
        char_start=start,
        char_end=len(text),
    )
    topic = Topic(
        subject_id=subject_id,
        title=topic_title,
        ordinal=0,
        origin="imported",
        status="active",
        chapter_id=document.chapter_id,
    )
    session.add_all([passage, topic])
    session.flush()
    session.add(TopicPassage(topic_id=topic.id, passage_id=passage.id))
    family = QuestionFamily(subject_id=subject_id, primary_topic_id=topic.id)
    session.add(family)
    session.flush()
    saved = QuestionVersion(
        family_id=family.id,
        version=1,
        text=question,
        style="short",
        difficulty="recall",
        source_policy="materials",
        secondary_topic_ids="[]",
        suggested_prep_s=10,
        suggested_answer_s=15,
        status=status,
        review_note="Do sprawdzenia." if status == "needs_review" else None,
        provenance_json=json.dumps(
            {
                "origin": "imported",
                "imported": True,
                "import": {"document_id": document.id, "row": 1},
                "prompt_version": "qa-import-v1",
                "job_id": None,
            }
        ),
    )
    session.add(saved)
    session.flush()
    rubric = {
        "essential_points": [
            {
                "id": f"p{n}",
                "text": answer if points == 1 else f"Punkt {n}: {answer}",
                "weight": round(1 / points, 4),
                "passage_ids": [passage.id],
                "basis": "source",
            }
            for n in range(1, points + 1)
        ],
        "model_answer": answer,
    }
    session.add(RubricVersion(question_version_id=saved.id, rubric_json=json.dumps(rubric)))
    session.commit()
    return saved


QUESTION_TAG = re.compile(r'<question index="(\d+)">')


def fake_import(points: int = 2, *, drop=(), bad=(), difficulty: str = "recall"):
    """A FakeTextGenerator callable for "questions.import": one item per <question> tag of the
    message with `points` points; `drop` leaves indexes out, `bad` returns them with none."""
    from app.features.qa_import.prompts import ImportedBatch, ImportedPoint, ImportedRubric

    def answer(messages) -> ImportedBatch:
        indexes = [int(i) for m in messages for i in QUESTION_TAG.findall(m.content)]
        return ImportedBatch(
            items=[
                ImportedRubric(
                    index=index,
                    difficulty=difficulty,
                    essential_points=[]
                    if index in bad
                    else [
                        ImportedPoint(text=f"Punkt {n}", weight=float(n), alternatives=["inaczej"])
                        for n in range(1, points + 1)
                    ],
                    misconceptions=["Błędne przekonanie"],
                )
                for index in indexes
                if index not in drop
            ]
        )

    return answer


def run_import(api, subject_id: int, data: bytes, filename: str = "set.csv", **form):
    """Previews, then imports with the preview's fingerprint; returns the import response
    (the job runs inside the call, as a background task of the test client)."""
    fields = {k: str(v) for k, v in form.items()}
    checked = api.post(
        f"/api/subjects/{subject_id}/qa-import/preview",
        files={"file": (filename, data, "application/octet-stream")},
        data=fields,
    )
    assert checked.status_code == 200, checked.text
    return api.post(
        f"/api/subjects/{subject_id}/qa-import",
        files={"file": (filename, data, "application/octet-stream")},
        data={**fields, "fingerprint": checked.json()["fingerprint"]},
    )
