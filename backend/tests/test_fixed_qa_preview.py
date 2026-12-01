import pytest
from sqlalchemy import func, select
from test_chapters_support import no_writes
from test_fixed_qa_support import imported_question, qa_csv
from test_topics_support import make_question, make_subject, make_topic, make_version, upgrade

from app.db.session import SessionLocal
from app.features.costs import estimates
from app.features.library.models import Chapter, Document
from app.features.qa_import.parser import MAX_FILE_BYTES
from app.features.topics.models import Topic

Q = [
    "Kto rządził w Atenach?",
    "Czym była Rada Pięciuset?",
    "kto rządził w atenach",
    "Krótkie",
    "Co to był ostracyzm?",
]
A = ["Zgromadzenie obywateli.", "Organem rady.", "Lud.", "Tak.", ""]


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


def preview(api, subject_id: int, data: bytes, filename: str = "set.csv", **form):
    return api.post(
        f"/api/subjects/{subject_id}/qa-import/preview",
        files={"file": (filename, data, "application/octet-stream")},
        data={k: str(v) for k, v in form.items()},
    )


def ok(response) -> dict:
    assert response.status_code == 200, response.text
    return response.json()


def five_rows() -> bytes:
    return qa_csv([[q, a, None] for q, a in zip(Q, A, strict=True)])


def test_preview_lists_every_row(api, subject):
    body = ok(preview(api, subject.id, five_rows()))
    assert (body["rows_total"], body["importable"]) == (5, 2)
    assert [r["row"] for r in body["rows"]] == [1, 2, 3, 4, 5]
    assert [r["status"] for r in body["rows"]] == ["ok", "ok", "duplicate", "problem", "problem"]
    assert body["rows"][2]["duplicate_of_row"] == 1
    assert body["rows"][2]["duplicate_in_bank"] is False
    assert body["rows"][3]["problems"] == ["question_short"]
    assert body["rows"][4]["problems"] == ["answer_missing"]
    assert body["filename"] == "set.csv" and body["format"] == "table"


def test_preview_marks_bank_duplicates(api, db, subject):
    other = make_subject(db, "Inny")
    make_question(db, other.id, None, text=Q[1])
    make_question(db, subject.id, None, text="Co to był ostracyzm", status="retired")
    data = qa_csv(
        [[Q[0], A[0], None], [Q[1], A[1], None], ["Co to był ostracyzm?", "Wygnanie.", None]]
    )
    assert [r["status"] for r in ok(preview(api, subject.id, data))["rows"]] == ["ok"] * 3
    make_question(db, subject.id, None, text="KTO rządził, w Atenach")
    rows = ok(preview(api, subject.id, data))["rows"]
    assert (rows[0]["status"], rows[0]["duplicate_in_bank"]) == ("duplicate", True)
    assert [r["status"] for r in rows[1:]] == ["ok", "ok"]


TOPIC_ROWS = [
    ["Kto rządził w Atenach?", "Lud.", "Ateny"],
    ["Czym była Rada Pięciuset?", "Organem.", "ateny "],
    ["Kto rządził w Sparcie?", "Królowie.", "Sparta"],
    ["Co to był ostracyzm?", "Wygnanie.", None],
]


def topics(api, subject_id: int, **form) -> list[tuple]:
    body = ok(preview(api, subject_id, qa_csv(TOPIC_ROWS), filename="Grecja.csv", **form))
    return [(t["title"], t["new"], t["questions"]) for t in body["topics"]]


def test_preview_topics(api, subject):
    assert topics(api, subject.id) == [("Ateny", True, 2), ("Sparta", True, 1), ("Grecja", True, 1)]


def _qa_topic(db, subject):
    imported_question(
        db, subject.id, question="Gdzie leżą Ateny?", answer="W Attyce.", topic_title="Ateny"
    )


def _qa_topic_by_hand(db, subject):
    _qa_topic(db, subject)
    topic = db.scalar(select(Topic).where(Topic.title == "Ateny"))
    topic.origin = "user"
    db.commit()


def _book_topic(db, subject):
    _, passages = make_version(db, subject.id, count=2, excluded=())
    make_topic(db, subject.id, "Ateny", passages[:1])


def _empty_topic(db, subject):
    make_topic(db, subject.id, "Ateny")


def _removed_topic(db, subject):
    _qa_topic(db, subject)
    db.scalar(select(Topic).where(Topic.title == "Ateny")).status = "removed"
    db.commit()


def _other_chapter(db, subject):
    _qa_topic(db, subject)
    chapter = Chapter(subject_id=subject.id, name="Inny", ordinal=1)
    db.add(chapter)
    db.flush()
    db.scalar(select(Topic).where(Topic.title == "Ateny")).chapter_id = chapter.id
    db.commit()


@pytest.mark.parametrize(
    ("build", "new"),
    [
        (_qa_topic, False),
        (_qa_topic_by_hand, False),
        (_book_topic, True),
        (_empty_topic, True),
        (_removed_topic, True),
        (_other_chapter, True),
    ],
)
def test_preview_topic_reuse(api, db, subject, build, new):
    build(db, subject)
    assert topics(api, subject.id)[0] == ("Ateny", new, 2)


def test_preview_title(api, subject):
    assert ok(preview(api, subject.id, five_rows(), filename="Moje pytania.csv"))["title"] == (
        "Moje pytania"
    )
    long = "T" * 350
    body = ok(preview(api, subject.id, qa_csv([[Q[0], A[0], None]]), title=long))
    assert body["title"] == "T" * 300
    assert body["topics"] == [{"title": "T" * 200, "new": True, "questions": 1}]


def test_preview_estimate(api, db, settings, subject):
    rows = [[f"Pytanie numer {n} o Ateny?", f"Odpowiedź {n}.", None] for n in range(9)]
    body = ok(preview(api, subject.id, qa_csv(rows)))
    estimate = body["estimate"]
    assert estimate["kind"] == "questions.import"
    assert (estimate["questions"], estimate["minutes"]) == (9, 1)
    assert estimate["usd"] > 0
    chars = [len(q) + len(a) for q, a, _ in rows]
    expected = estimates.estimate_job(
        db,
        settings,
        "questions.import",
        {
            "batches": [
                {"chars": sum(chars[:8]), "count": 8},
                {"chars": sum(chars[8:]), "count": 1},
            ]
        },
        chars_per_token=estimates._subject_chars_per_token(db, subject.id),
    )
    assert estimate["usd"] == expected.usd
    settings.spending_ceiling_usd = expected.usd / 10
    assert ok(preview(api, subject.id, qa_csv(rows)))["estimate"]["fits"] is False


def test_preview_truncates_answers(api, subject):
    row = ok(preview(api, subject.id, qa_csv([[Q[0], "x" * 1000, None]])))["rows"][0]
    assert (len(row["answer"]), row["answer_chars"]) == (300, 1000)


def test_preview_writes_nothing(api, db, settings, subject):
    chapters_before = db.scalar(select(func.count()).select_from(Chapter))
    no_writes(lambda: ok(preview(api, subject.id, five_rows(), chapter_name="Nowy rozdział")))
    db.expire_all()
    assert db.scalar(select(func.count()).select_from(Document)) == 0
    assert db.scalar(select(func.count()).select_from(Topic)) == 0
    assert db.scalar(select(func.count()).select_from(Chapter)) == chapters_before
    documents = settings.data_dir / "documents"
    assert not documents.exists() or not any(documents.rglob("*"))


def test_preview_errors(api, db, subject):
    other = make_subject(db, "Inny")
    db.commit()
    foreign = db.scalar(select(Chapter.id).where(Chapter.subject_id == other.id))
    data = five_rows()
    assert preview(api, 9999, data).status_code == 404
    assert preview(api, subject.id, data, filename="a.pdf").status_code == 415
    assert preview(api, subject.id, b"x" * (MAX_FILE_BYTES + 1)).status_code == 413
    bad = preview(api, subject.id, "question;answer\nżółć?;tak\n".encode("cp1250"))
    assert bad.status_code == 422 and "UTF-8" in bad.json()["detail"]
    no_header = preview(api, subject.id, b"question;topic\nA;B\n")
    assert no_header.status_code == 422
    assert no_header.json()["detail"].startswith("The first row must name the columns")
    unclosed = preview(api, subject.id, f'question;answer\n{Q[0]};"otwarte\n'.encode())
    assert unclosed.status_code == 422
    assert unclosed.json()["detail"].startswith("The file could not be read as a table")
    many = qa_csv([[f"Pytanie numer {n}?", "Tak.", None] for n in range(501)])
    too_many = preview(api, subject.id, many)
    assert too_many.status_code == 422 and "501" in too_many.json()["detail"]
    assert preview(api, subject.id, data, chapter_id=foreign).status_code == 422
    own = db.scalar(select(Chapter.id).where(Chapter.subject_id == subject.id))
    both = preview(api, subject.id, data, chapter_id=own, chapter_name="X")
    assert both.status_code == 422


def test_fingerprint_changes(api, db, subject):
    def fingerprint(data=None, **form) -> str:
        return ok(preview(api, subject.id, data or five_rows(), **form))["fingerprint"]

    first = fingerprint()
    assert fingerprint() == first
    assert fingerprint(title="Inny tytuł") != first
    assert fingerprint(chapter_name="Rozdział 2") != first
    changed = qa_csv([[q, a + " Zmiana." if a else a, None] for q, a in zip(Q, A, strict=True)])
    assert fingerprint(changed) != first
    make_question(db, subject.id, None, text=Q[1])
    assert fingerprint() != first
