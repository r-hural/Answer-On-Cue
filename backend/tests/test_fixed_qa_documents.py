import pytest
from sqlalchemy import func, select
from test_chapters_support import add_job
from test_costs_support import NOW, ZONE, seed_usage
from test_doc_versions_support import paragraph, statements
from test_fixed_qa_support import fake_import, qa_csv, run_import
from test_questions_support import QuestionFaker, all_good
from test_topics_support import make_subject, make_topic, upgrade

from app.db.session import SessionLocal
from app.features.costs import usage_report
from app.features.jobs.models import AiJob
from app.features.library import service as library
from app.features.library.models import Document, DocumentVersion, SourcePassage
from app.features.providers.fakes import FakeTextGenerator
from app.features.providers.registry import _generation_dep
from app.features.questions import service as questions
from app.features.questions.models import QuestionVersion
from app.features.topics.models import Topic, TopicPassage

# Six passages; the fourth holds the "Bibliografia" marker, so two are suggested as back matter.
BOOK = "\n\n".join(
    [paragraph(n) for n in range(1, 4)]
    + [paragraph(4) + " Bibliografia"]
    + [paragraph(n, "historii") for n in range(5, 7)]
)


@pytest.fixture
def db(settings):
    upgrade(settings.effective_database_url)
    with SessionLocal(settings.effective_database_url) as session:
        yield session


@pytest.fixture
def generator():
    return {
        "value": FakeTextGenerator(
            {
                "questions.import": fake_import(),
                "questions.generate": QuestionFaker(),
                "questions.verify": all_good,
            }
        )
    }


@pytest.fixture
def api(client, db, generator):
    client.app.dependency_overrides[_generation_dep] = lambda: generator["value"]
    return client


def book_document(db, settings, subject_id: int, text: str = BOOK) -> Document:
    out = library.create_document(db, settings, subject_id, "ateny.txt", text.encode(), "Ateny")
    return db.get(Document, out.id)


@pytest.fixture
def world(api, db, settings) -> dict:
    """One extracted book (topic "Demokracja" over its passages) and one imported set."""
    subject = make_subject(db)
    db.commit()
    book = book_document(db, settings, subject.id)
    passages = list(book.versions[-1].passages)
    book_topic = make_topic(db, subject.id, "Demokracja", passages, ordinal=0)
    rows = [
        ["Kto rządził w Atenach?", "Zgromadzenie. Bibliografia: Herodot.", "Ateny"],
        ["Czym była Rada Pięciuset?", "Organem przygotowującym obrady.", "Ateny"],
    ]
    body = run_import(api, subject.id, qa_csv(rows), title="Zestaw")
    assert body.status_code == 202, body.text
    db.expire_all()
    qa = db.get(Document, body.json()["document"]["id"])
    qa_topic = db.scalar(select(Topic).where(Topic.origin == "imported"))
    return {
        "subject": subject.id,
        "book": book,
        "book_version": book.versions[-1].id,
        "book_topic": book_topic.id,
        "book_passages": [p.id for p in passages],
        "qa": qa,
        "qa_version": qa.versions[-1].id,
        "qa_topic": qa_topic.id,
        "qa_passages": [p.id for p in qa.versions[-1].passages],
    }


def jobs_count(db) -> int:
    db.expire_all()
    return db.scalar(select(func.count()).select_from(AiJob))


def test_extraction_is_refused(api, db, world):
    before = jobs_count(db)
    response = api.post("/api/topics/extract", json={"document_version_id": world["qa_version"]})
    assert response.status_code == 409
    assert response.json()["detail"] == library.QA_NO_EXTRACTION
    assert jobs_count(db) == before


def test_per_book_generation_is_refused(api, world):
    response = api.post(
        "/api/questions/generate",
        json={
            "subject_id": world["subject"],
            "per_topic": 1,
            "document_version_id": world["qa_version"],
        },
    )
    assert response.status_code == 409
    assert response.json()["detail"] == library.QA_NO_GENERATION


def test_replace_is_refused(api, db, settings, world):
    files = {"file": ("nowy.txt", b"Nowa tresc pliku.", "text/plain")}
    document_id = world["qa"].id
    uploaded = api.post(f"/api/documents/{document_id}/versions", files=files)
    assert uploaded.status_code == 409
    assert uploaded.json()["detail"] == library.QA_NO_REPLACE
    previewed = api.post(f"/api/documents/{document_id}/versions/preview", files=files)
    assert previewed.status_code == 409
    assert previewed.json()["detail"] == library.QA_NO_REPLACE
    staging = settings.data_dir / "staging" / "versions"
    assert not staging.exists() or not any(staging.rglob("*"))
    assert api.get(f"/api/documents/{document_id}").json()["version_count"] == 1


def test_estimates_are_zero(api, world):
    extraction = api.get(
        f"/api/costs/estimate/extraction?document_version_id={world['qa_version']}"
    ).json()
    assert (extraction["usd"], extraction["sections"]) == (0, 0)
    generation = api.post(
        "/api/costs/estimate/generation",
        json={
            "subject_id": world["subject"],
            "per_topic": 1,
            "document_version_id": world["qa_version"],
        },
    ).json()
    assert generation["questions"] == 0


def test_back_matter_suggestion_is_empty(api, world):
    qa = api.get(f"/api/document-versions/{world['qa_version']}/back-matter").json()
    assert (qa["count"], qa["passage_ids"]) == (0, [])
    book = api.get(f"/api/document-versions/{world['book_version']}/back-matter").json()
    assert book["count"] > 0


def test_exclusion_is_unchanged(api, db, world):
    first = world["qa_passages"][0]
    patched = api.patch(f"/api/passages/{first}", json={"excluded": True})
    assert patched.status_code == 200, patched.text
    listed = api.get(f"/api/questions?subject_id={world['subject']}").json()
    asked = [q for q in listed if q["text"] == "Kto rządził w Atenach?"]
    assert len(asked) == 1 and asked[0]["status"] == "active"
    edited = api.put(f"/api/questions/{asked[0]['version_id']}", json={"text": "Kto rządził?!"})
    assert edited.status_code == 422
    assert "no source for a point" in edited.json()["detail"]


def test_move_takes_its_topics(api, db, world):
    shared = make_topic(
        db,
        world["subject"],
        "Wspólny",
        [db.get(SourcePassage, world["book_passages"][0])],
        ordinal=5,
    )
    db.add(TopicPassage(topic_id=shared.id, passage_id=world["qa_passages"][1]))
    db.commit()
    moved = api.post(
        f"/api/documents/{world['qa'].id}/chapter", json={"new_chapter_name": "Zestawy"}
    )
    assert moved.status_code == 200, moved.text
    target = moved.json()["chapter_id"]
    db.expire_all()
    assert db.get(Topic, world["qa_topic"]).chapter_id == target
    assert db.get(Topic, shared.id).chapter_id != target


def test_move_and_replace_wait_for_a_live_import(api, db, world):
    add_job(db, "questions.import", world["subject"], world["qa_version"], "queued")
    moved = api.post(
        f"/api/documents/{world['book'].id}/chapter", json={"new_chapter_name": "Inny"}
    )
    assert moved.status_code == 409
    assert (
        moved.json()["detail"]
        == "Wait for the topic or question work of this subject to finish first."
    )


def test_version_flags_and_detail(api, world):
    detail = api.get(f"/api/documents/{world['qa'].id}").json()
    assert detail["kind"] == "qa"
    latest = detail["latest_version"]
    assert latest["topics_extracted_at"] is None and latest["questions_generated_at"] is None
    assert latest["topic_count"] == 1
    passages = api.get(f"/api/document-versions/{world['qa_version']}/passages").json()["items"]
    assert [(p["heading"], p["text"]) for p in passages] == [
        ("Kto rządził w Atenach?", "Zgromadzenie. Bibliografia: Herodot."),
        ("Czym była Rada Pięciuset?", "Organem przygotowującym obrady."),
    ]


def test_subject_wide_generation_skips_qa_topics(api, db, settings, world):
    s = world["subject"]
    assert questions.generation_topic_ids(db, s, None) == [world["book_topic"]]
    assert questions.generation_topic_ids(db, s, [world["qa_topic"]]) == [world["qa_topic"]]
    both = make_topic(db, s, "Oba", [db.get(SourcePassage, world["book_passages"][0])], ordinal=7)
    db.add(TopicPassage(topic_id=both.id, passage_id=world["qa_passages"][0]))
    empty = make_topic(db, s, "Pusty", ordinal=8)
    db.commit()
    assert questions.generation_topic_ids(db, s, None) == [world["book_topic"], both.id, empty.id]

    only = make_subject(db, "Tylko zestaw")
    db.commit()
    started = run_import(api, only.id, qa_csv([["Kto rządził w Sparcie?", "Królowie.", None]]))
    assert started.status_code == 202, started.text
    response = api.post("/api/questions/generate", json={"subject_id": only.id, "per_topic": 1})
    assert response.status_code == 409
    assert response.json()["detail"] == questions.ONLY_QA_TOPICS


def flags(api, subject_id: int) -> dict[str, bool]:
    body = api.get(f"/api/topics?subject_id={subject_id}").json()
    return {t["title"]: t["qa_only"] for t in body}


def test_topic_output_marks_qa_only(api, db, world):
    s = world["subject"]
    book_passage = db.get(SourcePassage, world["book_passages"][0])
    both = make_topic(db, s, "Oba", [book_passage], ordinal=7)
    db.add(TopicPassage(topic_id=both.id, passage_id=world["qa_passages"][0]))
    make_topic(db, s, "Pusty", ordinal=8)
    excluded_book = make_topic(db, s, "Wykluczona książka", [book_passage], ordinal=9)
    db.add(TopicPassage(topic_id=excluded_book.id, passage_id=world["qa_passages"][1]))
    db.commit()
    assert flags(api, s) == {
        "Demokracja": False,
        "Ateny": True,
        "Oba": False,
        "Pusty": False,
        "Wykluczona książka": False,
    }
    book_passage.excluded = True
    db.commit()
    assert flags(api, s)["Wykluczona książka"] is True
    assert flags(api, s)["Ateny"] is True

    def count_for(subject_id: int) -> int:
        return len(statements(lambda: api.get(f"/api/topics?subject_id={subject_id}")))

    one = make_subject(db, "Jeden")
    five = make_subject(db, "Pięć")
    db.commit()
    rows = [[f"Pytanie numer {n} o Ateny?", "Tak.", f"Temat {n}"] for n in range(5)]
    assert run_import(api, one.id, qa_csv(rows[:1])).status_code == 202
    assert run_import(api, five.id, qa_csv(rows)).status_code == 202
    assert count_for(one.id) == count_for(five.id)


def test_explicit_generation_from_a_qa_topic_works(api, db, world):
    response = api.post(
        "/api/questions/generate",
        json={
            "subject_id": world["subject"],
            "topic_ids": [world["qa_topic"]],
            "per_topic": 1,
            "style": "short",
            "difficulty": "recall",
        },
    )
    assert response.status_code == 202, response.text
    db.expire_all()
    generated = [
        q for q in db.scalars(select(QuestionVersion)) if '"origin": "ai"' in q.provenance_json
    ]
    assert len(generated) == 1
    detail = api.get(f"/api/questions/{generated[0].id}").json()
    cited = {pid for p in detail["rubric"]["essential_points"] for pid in p["passage_ids"]}
    assert cited <= set(world["qa_passages"]) and cited


def test_usage_counts_as_library_work(client, db, settings):
    url = settings.effective_database_url
    upgrade(url)
    seed_usage(url, 0.25, operation="questions.import", role="generation", started_at=NOW)
    summary = usage_report.summary(db, client.app.state.settings, "2026-10", tz=ZONE)
    assert summary.library_usd == pytest.approx(0.25)


def test_book_version_is_unchanged(api, db, world):
    assert db.get(DocumentVersion, world["book_version"]).status == "imported"
    detail = api.get(f"/api/documents/{world['book'].id}").json()
    assert detail["kind"] == "book"
