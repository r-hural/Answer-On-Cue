import json

import pytest
from test_assessment_support import ai, question, rubric
from test_doc_versions_support import V2, document_text, replace_world
from test_fixed_qa_support import imported_question
from test_topics_support import make_question, make_subject, upgrade

from app.db.session import SessionLocal
from app.features.assessment.schemas import AssessmentInput
from app.features.assessment.scoring import completeness_from_points
from app.features.assessment.service import validate_output
from app.features.questions import service
from app.features.questions.models import QuestionVersion
from app.features.questions.prompts import GeneratedQuestion
from app.features.questions.schemas import EssentialPoint, Rubric
from app.features.questions.validation import REASON_POINTS, validate_question

QUESTION = "Jaka jest stolica Francji?"
ANSWER = "Paryż."


@pytest.fixture
def db(settings):
    upgrade(settings.effective_database_url)
    with SessionLocal(settings.effective_database_url) as session:
        yield session


@pytest.fixture
def api(client, db):
    return client


@pytest.fixture
def subject(db):
    found = make_subject(db)
    db.commit()
    return found


def one_point(db, subject, **over) -> QuestionVersion:
    return imported_question(db, subject.id, question=QUESTION, answer=ANSWER, **over)


def candidate(points: int) -> GeneratedQuestion:
    return GeneratedQuestion(
        text=QUESTION,
        style="short",
        difficulty="recall",
        rubric=Rubric(
            essential_points=[
                EssentialPoint(id=f"p{n}", text=f"Punkt {n}", weight=2.0, passage_ids=[1])
                for n in range(1, points + 1)
            ],
            model_answer=ANSWER,
        ),
        suggested_prep_s=10,
        suggested_answer_s=20,
    )


def test_validation_minimum_is_a_parameter():
    assert validate_question(candidate(1), {1}, []).reason == REASON_POINTS
    accepted = validate_question(candidate(1), {1}, [], min_points=1).question
    assert accepted is not None
    assert [(p.id, p.weight) for p in accepted.rubric.essential_points] == [("p1", 1.0)]
    assert validate_question(candidate(0), {1}, [], min_points=1).reason == REASON_POINTS
    assert validate_question(candidate(2), {1}, []).question is not None


def test_edit_saves_a_one_point_question(api, db, subject):
    saved = one_point(db, subject)
    before = api.get(f"/api/questions/{saved.id}").json()
    rubric = before["rubric"]
    rubric["essential_points"][0]["text"] = "Stolicą Francji jest Paryż."
    response = api.put(f"/api/questions/{saved.id}", json={"rubric": rubric})
    assert response.status_code == 200, response.text
    edited = response.json()
    assert edited["version"] == 2
    assert edited["origin"] == "user" and edited["imported"] is True
    points = edited["rubric"]["essential_points"]
    assert len(points) == 1 and points[0]["weight"] == 1.0
    assert points[0]["text"] == "Stolicą Francji jest Paryż."
    assert points[0]["passage_ids"] == before["rubric"]["essential_points"][0]["passage_ids"]


def test_edit_keeps_the_answer_unless_changed(api, db, subject):
    answer = "Paryż,\n  nad Sekwaną."
    saved = imported_question(db, subject.id, question=QUESTION, answer=answer)
    response = api.put(f"/api/questions/{saved.id}", json={"text": "Co jest stolicą Francji?"})
    assert response.status_code == 200, response.text
    assert response.json()["rubric"]["model_answer"] == answer


def test_imported_flag(api, db, subject):
    saved = one_point(db, subject)
    body = api.get(f"/api/questions/{saved.id}").json()
    assert (body["origin"], body["imported"]) == ("imported", True)
    generated = make_question(db, subject.id, None)
    body = api.get(f"/api/questions/{generated.id}").json()
    assert (body["origin"], body["imported"]) == ("ai", False)


def test_keep_carries_the_flag(api, db, settings):
    world = replace_world(db, settings)
    q2 = db.get(QuestionVersion, world["q"]["q2"])
    q2.provenance_json = json.dumps({"origin": "imported", "imported": True})
    db.commit()
    change = api.post(
        f"/api/documents/{world['a']}/versions/preview",
        files={"file": ("demokracja-2.txt", document_text(V2), "text/plain")},
    ).json()
    applied = api.post(
        f"/api/documents/{world['a']}/versions/{change['token']}/apply",
        json={"fingerprint": change["fingerprint"]},
    )
    assert applied.status_code == 201, applied.text
    kept = service.keep_question(db, world["q"]["q2"])
    assert (kept.origin, kept.imported) == ("kept", True)
    stored = db.get(QuestionVersion, kept.version_id)
    assert json.loads(stored.provenance_json)["imported"] is True


def test_check_and_retire(api, db, subject):
    saved = one_point(db, subject, status="needs_review")
    checked = api.post(f"/api/questions/{saved.id}/checked")
    assert checked.status_code == 200, checked.text
    assert (checked.json()["status"], checked.json()["review_note"]) == ("active", None)
    retired = api.post(f"/api/questions/{saved.id}/retire")
    assert retired.status_code == 200, retired.text
    assert retired.json()["status"] == "retired"


def test_review_and_export(api, db, subject):
    saved = one_point(db, subject)
    review = api.put(f"/api/questions/{saved.id}/review", json={"verdict": "ok"})
    assert review.status_code == 200, review.text
    exported = api.get(f"/api/questions/reviews/export?subject_id={subject.id}")
    assert exported.status_code == 200
    assert QUESTION in exported.text
    assert f"- (1) {ANSWER} — Q 1" in exported.text
    assert f"Model answer: {ANSWER}" in exported.text


def test_scoring_one_point():
    one = rubric(weights=(1.0,))
    for status, expected in (("covered", 100), ("partial", 50), ("missing", 0)):
        assert completeness_from_points(ai(statuses=(status,)).points, one) == expected


def test_assessment_accepts_one_point():
    inp = AssessmentInput(
        question=question(rubric(weights=(1.0,))),
        transcript="Fotosynteza to proces…",
        outcome="answered",
    )
    assert validate_output(ai(statuses=("covered",)), inp) == []
    assert validate_output(ai(statuses=("covered", "missing")), inp) != []
