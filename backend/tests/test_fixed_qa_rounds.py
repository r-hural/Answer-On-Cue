import pytest
from sqlalchemy import select
from test_attempts_support import (
    ASSESS_TASK,
    FakeProviders,
    act,
    ai_for,
    answer_current,
    override_providers,
    post_answer,
    result,
)
from test_fixed_qa_support import fake_import, qa_csv, run_import
from test_questions_support import QuestionFaker, all_good
from test_topics_support import make_subject, upgrade

from app.db.session import SessionLocal
from app.features.jobs import service as jobs
from app.features.providers.fakes import FakeTextGenerator
from app.features.providers.registry import _generation_dep
from app.features.questions import service as questions
from app.features.questions.models import QuestionVersion
from app.features.topics.models import Topic

ROWS = [
    ["Kto sprawował władzę w Atenach?", "Władzę sprawowało zgromadzenie obywateli.", "Ateny"],
    ["Czym była Rada Pięciuset?", "Rada przygotowywała obrady zgromadzenia.", "Ateny"],
]
ANSWERS = {question: answer for question, answer, _ in ROWS}


@pytest.fixture
def db(settings):
    upgrade(settings.effective_database_url)
    with SessionLocal(settings.effective_database_url) as session:
        yield session


@pytest.fixture
def generator():
    return {"value": FakeTextGenerator({"questions.import": fake_import(points=2)})}


@pytest.fixture
def api(client, db, generator):
    client.app.dependency_overrides[_generation_dep] = lambda: generator["value"]
    return client


def imported_world(api, db, rows=ROWS) -> dict:
    subject = make_subject(db, "Zestaw ateński")
    db.commit()
    response = run_import(api, subject.id, qa_csv(rows), title="Ateny")
    assert response.status_code == 202, response.text
    body = response.json()
    db.expire_all()
    return {
        "subject": subject,
        "document": body["document"]["id"],
        "topic": db.scalar(select(Topic).where(Topic.subject_id == subject.id)).id,
    }


@pytest.fixture
def world(api, db) -> dict:
    return imported_world(api, db)


def start(api, world, count: int = 2, **config) -> dict:
    config.setdefault("scope", {"kind": "subject"})
    config.setdefault("source_policy", "materials")
    response = api.post(
        "/api/rounds",
        json={
            "subject_id": world["subject"].id,
            "config": {"feedback_timing": "practice", "question_count": count, **config},
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def asked_texts(api, db, round_body: dict) -> list[str]:
    state = api.get(f"/api/rounds/{round_body['id']}").json()
    ids = [item["question_version_id"] for item in state["items"]]
    return [db.get(QuestionVersion, version_id).text for version_id in ids]


def test_round_starts_from_an_imported_only_subject(api, db, world):
    body = start(api, world)
    assert sorted(asked_texts(api, db, body)) == sorted(ANSWERS)
    scoped = start(api, world, scope={"kind": "documents", "document_ids": [world["document"]]})
    assert sorted(asked_texts(api, db, scoped)) == sorted(ANSWERS)


def assessor_prompt(fake: FakeProviders) -> str:
    (call,) = fake.fake_assessor.calls
    return "\n".join([call["system"], *(m.content for m in call["messages"])])


def test_answer_is_assessed(api, db, world):
    fake = FakeProviders()
    override_providers(api.app, fake)
    rid = start(api, world, count=1)["id"]
    attempt = answer_current(api, rid)
    post_answer(api, attempt)
    body = result(api, attempt)
    assert body["status"] == "ready" and body["assessment"]["band"]
    prompt = assessor_prompt(fake)
    asked = next(text for text in ANSWERS if text in prompt)
    assert '<passage id="' in prompt
    assert ANSWERS[asked] in prompt


def test_one_point_question_is_assessed(api, db, generator):
    generator["value"] = FakeTextGenerator({"questions.import": fake_import(points=1)})
    world = imported_world(api, db, ROWS[:1])
    one = ai_for()  # judges p1 and p2: keep only p1, the one point of the rubric
    one.points = one.points[:1]
    assessor = FakeTextGenerator({ASSESS_TASK: one})
    override_providers(api.app, FakeProviders(assessor=assessor))
    rid = start(api, world, count=1)["id"]
    attempt = answer_current(api, rid)
    post_answer(api, attempt)
    body = result(api, attempt)
    assert body["status"] == "ready"
    assert body["assessment"]["scores"]["completeness"] == 100


def test_fallback_question_is_not_asked_until_checked(api, db, generator):
    generator["value"] = FakeTextGenerator({"questions.import": fake_import(drop=(1,))})
    world = imported_world(api, db)
    fallback = db.scalar(select(QuestionVersion).where(QuestionVersion.status == "needs_review"))
    assert fallback is not None
    too_many = api.post(
        "/api/rounds",
        json={
            "subject_id": world["subject"].id,
            "config": {
                "feedback_timing": "practice",
                "question_count": 2,
                "scope": {"kind": "subject"},
                "source_policy": "materials",
            },
        },
    )
    assert too_many.status_code == 409  # only one question is in the pool
    assert asked_texts(api, db, start(api, world, count=1)) == [
        text for text in ANSWERS if text != fallback.text
    ]
    assert api.post(f"/api/questions/{fallback.id}/checked").status_code == 200
    assert sorted(asked_texts(api, db, start(api, world, count=2))) == sorted(ANSWERS)


def finish_round(api, world) -> int:
    override_providers(api.app, FakeProviders())
    rid = start(api, world, count=1)["id"]
    attempt = answer_current(api, rid)
    post_answer(api, attempt)
    assert result(api, attempt)["status"] == "ready"
    state = api.get(f"/api/rounds/{rid}").json()
    if state["status"] != "finished":
        state = act(api, rid, "next", "feedback")
    assert state["status"] == "finished"
    return rid


def test_coverage_and_trends(api, db, world):
    rid = finish_round(api, world)
    coverage = api.get(f"/api/coverage/subjects/{world['subject'].id}").json()
    (topic,) = coverage["topics"]
    assert topic["title"] == "Ateny"
    (line,) = topic["objectives"]
    assert line["objective_id"] is None and line["text"] is None
    assert line["answers"] == 1 and line["status"] != "not_practised"
    trends = api.get("/api/trends", params={"subject_id": world["subject"].id}).json()
    assert [p["round_id"] for p in trends["points"]] == [rid]


def test_follow_up_uses_the_answer_passage(api, db, world):
    fake = FakeProviders()
    override_providers(api.app, fake)
    rid = start(api, world, count=1, follow_ups={"enabled": True})["id"]
    attempt = answer_current(api, rid)
    post_answer(api, attempt)
    calls = fake.fake_follow_up.calls
    assert calls, "no follow-up was generated"
    message = "\n".join(m.content for m in calls[0]["messages"])
    asked = next(text for text in ANSWERS if text in message)
    assert ANSWERS[asked] in message and '<passage id="' in message


def test_extension_can_generate_for_an_imported_topic(api, db, settings, world):
    job, created = questions.start_generation_job(
        db, world["subject"].id, [world["topic"]], 1, "short", "recall"
    )
    assert created
    assert len(jobs.load_params(job)["batches"]) == 1
    faker = FakeTextGenerator({"questions.generate": QuestionFaker(), "questions.verify": all_good})
    jobs.run_job(job.id, settings, faker)
    db.expire_all()
    origins = ['"origin": "ai"' in q.provenance_json for q in db.scalars(select(QuestionVersion))]
    assert origins.count(True) == 1 and origins.count(False) == 2
