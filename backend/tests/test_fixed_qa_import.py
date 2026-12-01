import hashlib
import json

import pytest
from sqlalchemy import func, select
from test_fixed_qa_support import fake_import, qa_csv, run_import
from test_topics_support import make_question, make_subject, make_topic, make_version, upgrade

from app.db.session import SessionLocal
from app.features.jobs import service as jobs
from app.features.jobs.models import AiJob
from app.features.library import service as library
from app.features.library.models import Chapter, Document, DocumentVersion, SourcePassage
from app.features.providers.fakes import FakeTextGenerator
from app.features.providers.registry import _generation_dep
from app.features.providers.types import ProviderError
from app.features.qa_import import service as qa
from app.features.questions.models import QuestionFamily, QuestionVersion, RubricVersion
from app.features.questions.schemas import Rubric
from app.features.questions.validation import DURATIONS
from app.features.topics.models import Topic, TopicPassage


@pytest.fixture
def db(settings):
    upgrade(settings.effective_database_url)
    with SessionLocal(settings.effective_database_url) as session:
        yield session


@pytest.fixture
def generator():
    return {"value": FakeTextGenerator({"questions.import": fake_import()})}


@pytest.fixture
def api(client, db, generator):
    client.app.dependency_overrides[_generation_dep] = lambda: generator["value"]
    return client


@pytest.fixture
def subject(db):
    found = make_subject(db)
    db.commit()
    return found


def rows_of(n: int, topic=None, start: int = 1) -> list[list]:
    return [
        [f"Pytanie numer {i} o starożytne Ateny?", f"Odpowiedź numer {i}.", topic]
        for i in range(start, start + n)
    ]


def started(response) -> dict:
    assert response.status_code == 202, response.text
    return response.json()


def questions(db, subject_id: int) -> list[QuestionVersion]:
    db.expire_all()
    return list(
        db.scalars(
            select(QuestionVersion)
            .join(QuestionFamily, QuestionFamily.id == QuestionVersion.family_id)
            .where(QuestionFamily.subject_id == subject_id)
            .order_by(QuestionVersion.id)
        )
    )


def provenance(question: QuestionVersion) -> dict:
    return json.loads(question.provenance_json)


def rubric_of(db, question: QuestionVersion) -> Rubric:
    row = db.scalar(select(RubricVersion).where(RubricVersion.question_version_id == question.id))
    return Rubric.model_validate_json(row.rubric_json)


def job_of(db, job_id: int) -> AiJob:
    db.expire_all()
    return db.get(AiJob, job_id)


def summary(api, job_id: int) -> dict:
    return api.get(f"/api/jobs/{job_id}").json()["summary"]


def count(db, model) -> int:
    db.expire_all()
    return db.scalar(select(func.count()).select_from(model))


def test_import_stores_the_set(api, db, settings, subject):
    data = qa_csv(
        [
            ["Kto rządził w Atenach?", "Zgromadzenie.", "A"],
            ["Czym była Rada Pięciuset?", "Organem.", "A"],
            ["Kto rządził w Sparcie?", "Królowie.", "B"],
        ]
    )
    body = started(run_import(api, subject.id, data, title="Grecja"))
    assert (body["imported"], body["skipped"]) == (3, 0)
    assert body["document"]["kind"] == "qa" and body["document"]["title"] == "Grecja"
    documents = list(db.scalars(select(Document)))
    assert [(d.kind, d.title) for d in documents] == [("qa", "Grecja")]
    (version,) = documents[0].versions
    assert (version.version, version.status, version.mime) == (1, "imported", "text/csv")
    assert version.sha256 == hashlib.sha256(data).hexdigest()
    assert version.stored_path.endswith("v1.csv")
    assert (settings.data_dir / version.stored_path).read_bytes() == data
    passages = list(version.passages)
    assert [(p.ordinal, p.locator) for p in passages] == [(0, "Q 1"), (1, "Q 2"), (2, "Q 3")]
    assert [p.heading for p in passages][0] == "Kto rządził w Atenach?"
    assert [p.text for p in passages] == ["Zgromadzenie.", "Organem.", "Królowie."]
    for p in passages:
        assert version.extracted_text[p.char_start : p.char_end] == p.text
    topics = list(db.scalars(select(Topic).order_by(Topic.id)))
    assert [(t.title, t.origin, t.status) for t in topics] == [
        ("A", "imported", "active"),
        ("B", "imported", "active"),
    ]
    links = set(db.execute(select(TopicPassage.topic_id, TopicPassage.passage_id)).all())
    assert links == {
        (topics[0].id, passages[0].id),
        (topics[0].id, passages[1].id),
        (topics[1].id, passages[2].id),
    }


def test_questions_are_verbatim(api, db, subject):
    answer = "Pierwsza linia,\n  druga linia;\ntrzecia z „cudzysłowem”."
    data = qa_csv([["Kto rządził w Atenach?", answer, None], ["Czym była Rada?", "Organem.", None]])
    job_id = started(run_import(api, subject.id, data))["job_id"]
    saved = questions(db, subject.id)
    assert [q.text for q in saved] == ["Kto rządził w Atenach?", "Czym była Rada?"]
    passages = {p.heading: p.id for p in db.scalars(select(SourcePassage))}
    for question, expected in zip(saved, [answer, "Organem."], strict=True):
        rubric = rubric_of(db, question)
        assert rubric.model_answer == expected
        assert (question.source_policy, question.status, question.version) == (
            "materials",
            "active",
            1,
        )
        assert question.objective_id is None
        points = rubric.essential_points
        assert [p.id for p in points] == ["p1", "p2"]
        assert all(p.basis == "source" for p in points)
        assert all(p.passage_ids == [passages[question.text]] for p in points)
        assert abs(sum(p.weight for p in points) - 1.0) < 1e-9
        assert rubric.enrichment_points == [] and rubric.major_error_rules == []
        assert rubric.source_issues == []
        meta = provenance(question)
        assert (meta["origin"], meta["imported"], meta["prompt_version"]) == (
            "imported",
            True,
            "qa-import-v1",
        )
        assert meta["job_id"] == job_id and meta["import"]["row"] in (1, 2)


def test_batches_of_8(api, db, generator, subject):
    job_id = started(run_import(api, subject.id, qa_csv(rows_of(17))))["job_id"]
    calls = generator["value"].calls
    assert [c["task"] for c in calls] == ["questions.import"] * 3
    assert [c["messages"][0].content.count("<question ") for c in calls] == [8, 8, 1]
    assert all(c["max_output_tokens"] == 8000 for c in calls)
    assert [c["operation_id"] for c in calls] == [
        f"questions.import:{job_id}:{i}" for i in range(3)
    ]
    job = job_of(db, job_id)
    assert (job.status, job.steps_total) == ("done", 3)


def test_style_and_times(api, db, subject):
    data = qa_csv(
        [
            ["Pierwsze pytanie o Ateny?", "a" * 360, None],
            ["Drugie pytanie o Ateny?", "b" * 361, None],
        ]
    )
    started(run_import(api, subject.id, data))
    short, long = questions(db, subject.id)
    assert (short.style, long.style) == ("short", "open")
    assert (short.suggested_prep_s, long.suggested_prep_s) == (10, 30)
    assert short.suggested_answer_s == 45  # 360 / 12 * 1.5 = 45
    assert long.suggested_answer_s == 50  # 45.1 rounded up to 5 s
    for question in (short, long):
        prep, answer = DURATIONS[question.style]
        assert prep[0] <= question.suggested_prep_s <= prep[1]
        assert answer[0] <= question.suggested_answer_s <= answer[1]
    started(run_import(api, subject.id, qa_csv([["Trzecie pytanie o Ateny?", "Tak.", None]])))
    assert questions(db, subject.id)[-1].suggested_answer_s == DURATIONS["short"][1][0]


def test_one_point_rubric(api, db, generator, subject):
    generator["value"] = FakeTextGenerator({"questions.import": fake_import(points=1)})
    started(run_import(api, subject.id, qa_csv(rows_of(1))))
    (question,) = questions(db, subject.id)
    points = rubric_of(db, question).essential_points
    assert question.status == "active"
    assert [(p.id, p.weight) for p in points] == [("p1", 1.0)]


def test_unknown_difficulty_becomes_recall(api, db, generator, subject):
    generator["value"] = FakeTextGenerator(
        {"questions.import": fake_import(difficulty="legendary")}
    )
    started(run_import(api, subject.id, qa_csv(rows_of(1))))
    assert questions(db, subject.id)[0].difficulty == "recall"
    generator["value"] = FakeTextGenerator({"questions.import": fake_import(difficulty="apply")})
    started(run_import(api, subject.id, qa_csv(rows_of(1, start=5))))
    assert questions(db, subject.id)[-1].difficulty == "apply"


def assert_fallback(db, question: QuestionVersion) -> None:
    rubric = rubric_of(db, question)
    assert question.status == "needs_review"
    assert question.review_note == qa.IMPORT_FALLBACK_NOTE
    assert [(p.text, p.weight) for p in rubric.essential_points] == [(rubric.model_answer, 1.0)]


def test_fallback_for_missing_and_invalid_rows(api, db, generator, subject):
    generator["value"] = FakeTextGenerator({"questions.import": fake_import(drop=(1,), bad=(2,))})
    job_id = started(run_import(api, subject.id, qa_csv(rows_of(4))))["job_id"]
    saved = questions(db, subject.id)
    assert len(saved) == 4
    by_row = {provenance(q)["import"]["row"]: q for q in saved}
    assert_fallback(db, by_row[2])
    assert_fallback(db, by_row[3])
    assert by_row[1].status == by_row[4].status == "active"
    assert "provider" not in provenance(by_row[2]) or provenance(by_row[2]).get("provider") is None
    assert job_of(db, job_id).status == "done"
    result = summary(api, job_id)
    assert (result["saved"], result["needs_review"], result["fallback_rows"]) == (4, 2, [2, 3])


@pytest.mark.parametrize(
    "points",
    [
        [{"text": "", "weight": 1.0}],
        [{"text": "Punkt", "weight": 0.0}],
        [{"text": "Punkt", "weight": float("nan")}],
        [{"text": f"Punkt {n}", "weight": 1.0} for n in range(9)],
    ],
)
def test_invalid_items_fall_back(api, db, generator, subject, points):
    from app.features.qa_import.prompts import ImportedBatch

    generator["value"] = FakeTextGenerator(
        {
            "questions.import": ImportedBatch.model_validate(
                {"items": [{"index": 0, "essential_points": points}]}
            )
        }
    )
    started(run_import(api, subject.id, qa_csv(rows_of(1))))
    assert_fallback(db, questions(db, subject.id)[0])


def test_fallback_for_an_invalid_batch(api, db, generator, subject):
    generator["value"] = FakeTextGenerator(
        {}, error=ProviderError("invalid_output", "anthropic", "not JSON")
    )
    job_id = started(run_import(api, subject.id, qa_csv(rows_of(3))))["job_id"]
    saved = questions(db, subject.id)
    assert len(saved) == 3
    for question in saved:
        assert_fallback(db, question)
    assert job_of(db, job_id).status == "done"


class FailingOnSecond:
    """Answers like fake_import, but the second call raises a rate limit."""

    def __init__(self) -> None:
        self.inner = FakeTextGenerator({"questions.import": fake_import()})
        self.calls = 0

    def generate_structured(self, *args, **kwargs):
        self.calls += 1
        if self.calls == 2:
            raise ProviderError("rate_limit", "anthropic", "slow down")
        return self.inner.generate_structured(*args, **kwargs)


def test_provider_error_fails_and_resume_finishes(api, db, generator, subject):
    generator["value"] = FailingOnSecond()
    job_id = started(run_import(api, subject.id, qa_csv(rows_of(12))))["job_id"]
    job = job_of(db, job_id)
    assert (job.status, job.steps_done) == ("failed", 1)
    assert len(questions(db, subject.id)) == 8
    assert summary(api, job_id)["pending_rows"] == list(range(9, 13))
    working = FakeTextGenerator({"questions.import": fake_import()})
    generator["value"] = working
    resumed = api.post(f"/api/jobs/{job_id}/resume")
    assert resumed.status_code == 202, resumed.text
    assert job_of(db, job_id).status == "done"
    saved = questions(db, subject.id)
    assert sorted(provenance(q)["import"]["row"] for q in saved) == list(range(1, 13))
    assert len(working.calls) == 1
    assert working.calls[0]["operation_id"] == f"questions.import:{job_id}:1"
    assert summary(api, job_id)["pending_rows"] == []


def test_skipped_rows_are_reported(api, db, settings, subject):
    make_question(db, subject.id, None, text="Pytanie z banku o Ateny?")
    data = qa_csv(
        [
            ["Pytanie pierwsze o Ateny?", "Tak.", None],
            ["Krótkie", "Tak.", None],
            ["pytanie pierwsze o ateny", "Nie.", None],
            ["Pytanie z banku o Ateny", "Może.", None],
            ["Pytanie piąte o Ateny?", "Tak.", None],
        ]
    )
    body = started(run_import(api, subject.id, data))
    assert (body["imported"], body["skipped"]) == (2, 3)
    result = summary(api, body["job_id"])
    assert result["problem_rows"] == [2]
    assert result["duplicate_rows"] == [3, 4]
    headings = set(db.scalars(select(SourcePassage.heading)))
    assert headings == {"Pytanie pierwsze o Ateny?", "Pytanie piąte o Ateny?"}
    version = db.scalar(select(DocumentVersion))
    assert (settings.data_dir / version.stored_path).read_bytes() == data


def test_every_row_is_accounted_for(api, db, generator, subject):
    generator["value"] = FakeTextGenerator({"questions.import": fake_import(drop=(0, 3))})
    make_question(db, subject.id, None, text="Pytanie numer 7 o starożytne Ateny?")
    rows = rows_of(12)
    rows[2][0] = "Krótkie"
    rows[5][1] = ""
    rows[9][0] = rows[0][0].upper()
    job_id = started(run_import(api, subject.id, qa_csv(rows)))["job_id"]
    result = summary(api, job_id)
    saved_rows = [provenance(q)["import"]["row"] for q in questions(db, subject.id)[1:]]
    everything = saved_rows + result["problem_rows"] + result["duplicate_rows"]
    everything += result["missing_rows"]
    assert sorted(everything) == list(range(1, 13))
    assert len(everything) == 12
    assert result["saved"] == len(saved_rows)


def test_duplicate_added_before_the_step(api, db, settings, generator, subject, monkeypatch):
    monkeypatch.setattr(jobs, "schedule", lambda *args, **kwargs: None)
    job_id = started(run_import(api, subject.id, qa_csv(rows_of(3))))["job_id"]
    make_question(db, subject.id, None, text="Pytanie numer 2 o starożytne Ateny")
    jobs.run_job(job_id, settings, generator["value"])
    saved = questions(db, subject.id)
    rows = [provenance(q)["import"]["row"] for q in saved if provenance(q)["origin"] == "imported"]
    assert sorted(rows) == [1, 3]
    assert summary(api, job_id)["duplicate_rows"] == [2]


def topic_titles(db) -> list[tuple]:
    db.expire_all()
    return [(t.title, t.origin) for t in db.scalars(select(Topic).order_by(Topic.id))]


def passages_of(db, topic_id: int) -> int:
    return db.scalar(
        select(func.count()).select_from(TopicPassage).where(TopicPassage.topic_id == topic_id)
    )


def test_reuses_only_an_imported_topic(api, db, subject):
    started(run_import(api, subject.id, qa_csv(rows_of(2, "Ateny"))))
    first = db.scalar(select(Topic))
    started(run_import(api, subject.id, qa_csv(rows_of(1, "ateny", start=5))))
    assert topic_titles(db) == [("Ateny", "imported")]
    assert passages_of(db, first.id) == 3
    # An edited topic (here its description) still holds only Q&A material: still reused.
    patched = api.patch(f"/api/topics/{first.id}", json={"description": "Opis tematu."})
    assert patched.status_code == 200, patched.text
    started(run_import(api, subject.id, qa_csv(rows_of(1, "ATENY", start=9))))
    assert len(topic_titles(db)) == 1
    assert passages_of(db, first.id) == 4


def test_a_book_topic_is_not_reused(api, db, subject):
    _, passages = make_version(db, subject.id, count=2, excluded=())
    book = make_topic(db, subject.id, "Ateny", passages[:1])
    started(run_import(api, subject.id, qa_csv(rows_of(2, "Ateny"))))
    assert topic_titles(db) == [("Ateny", "ai"), ("Ateny", "imported")]
    assert passages_of(db, book.id) == 1
    assert db.get(Topic, book.id).origin == "ai"


def test_chapter_name_creates_the_chapter_at_import(api, db, subject):
    body = started(run_import(api, subject.id, qa_csv(rows_of(2, "Ateny")), chapter_name="Część 2"))
    db.expire_all()
    chapter = db.scalar(select(Chapter).where(Chapter.name == "Część 2"))
    assert chapter is not None
    assert db.get(Document, body["document"]["id"]).chapter_id == chapter.id
    assert body["document"]["chapter_id"] == chapter.id
    assert {t.chapter_id for t in db.scalars(select(Topic))} == {chapter.id}
    assert json.loads(job_of(db, body["job_id"]).params_json)["chapter_id"] == chapter.id


def post_import(api, subject_id: int, data: bytes, fingerprint: str):
    return api.post(
        f"/api/subjects/{subject_id}/qa-import",
        files={"file": ("set.csv", data, "text/csv")},
        data={"fingerprint": fingerprint},
    )


def nothing_stored(db, settings) -> None:
    assert count(db, Document) == 0
    assert count(db, SourcePassage) == 0
    assert count(db, Topic) == 0
    assert count(db, AiJob) == 0
    documents = settings.data_dir / "documents"
    assert not documents.exists() or not any(documents.rglob("*"))


def test_fingerprint_mismatch(api, db, settings, subject):
    data = qa_csv(rows_of(2))
    right = api.post(
        f"/api/subjects/{subject.id}/qa-import/preview", files={"file": ("set.csv", data)}
    ).json()["fingerprint"]
    response = post_import(api, subject.id, data, "0" * 16)
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["message"] == qa.IMPORT_CHANGED
    assert detail["preview"]["fingerprint"] == right
    nothing_stored(db, settings)


def test_nothing_to_import(api, db, settings, subject):
    response = run_import(api, subject.id, qa_csv([["Krótkie", "Tak.", None]]))
    assert response.status_code == 422
    assert response.json()["detail"] == qa.NOTHING_TO_IMPORT
    nothing_stored(db, settings)


def test_second_import_while_live(api, db, subject, monkeypatch):
    monkeypatch.setattr(jobs, "schedule", lambda *args, **kwargs: None)
    started(run_import(api, subject.id, qa_csv(rows_of(2))))
    second = run_import(api, subject.id, qa_csv(rows_of(2, start=5)))
    assert second.status_code == 409
    assert second.json()["detail"] == qa.IMPORT_RUNNING


def test_over_budget_stores_nothing(api, db, settings, subject):
    settings.spending_ceiling_usd = 0.000001
    response = run_import(api, subject.id, qa_csv(rows_of(3)))
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["message"] and detail["estimate"]["kind"] == "questions.import"
    nothing_stored(db, settings)


def test_a_failed_store_leaves_nothing(api, db, settings, subject, monkeypatch):
    def broken(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(library, "write_file", broken)
    api_raising = api
    with pytest.raises(OSError):
        run_import(api_raising, subject.id, qa_csv(rows_of(2, "Ateny")))
    nothing_stored(db, settings)


def test_job_out(api, db, subject):
    body = started(run_import(api, subject.id, qa_csv(rows_of(2)), title="Mój zestaw"))
    job = api.get(f"/api/jobs/{body['job_id']}").json()
    assert job["kind"] == "questions.import"
    assert job["document_title"] == "Mój zestaw"
    assert job["chapter_id"] == body["document"]["chapter_id"]
    assert set(job["summary"]) == {
        "rows_total",
        "saved",
        "needs_review",
        "fallback_rows",
        "duplicate_rows",
        "problem_rows",
        "missing_rows",
        "pending_rows",
        "batches_total",
        "batches_done",
    }
