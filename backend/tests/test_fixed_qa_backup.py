import json
import shutil

import pytest
from sqlalchemy import create_engine, text
from test_backup_archive import apply, backup_path, make_backup, upload
from test_fixed_qa_support import fake_import, qa_csv
from test_languages_backup import older_backup
from test_topics_support import upgrade

from app.db.session import SessionLocal
from app.features.providers.fakes import FakeTextGenerator
from app.features.providers.registry import _generation_dep
from app.main import create_app

ROWS = [
    ["Kto sprawował władzę w Atenach?", "Zgromadzenie obywateli.", "Ateny"],
    ["Czym była Rada Pięciuset?", "Organem przygotowującym obrady.", "Ateny"],
]


@pytest.fixture
def db(settings):
    upgrade(settings.effective_database_url)
    with SessionLocal(settings.effective_database_url) as session:
        yield session


@pytest.fixture
def api(settings, db):
    from conftest import local_client

    client = local_client(create_app(settings))
    fake = FakeTextGenerator({"questions.import": fake_import()})
    client.app.dependency_overrides[_generation_dep] = lambda: fake
    return client


def import_set(api, name: str = "Zestaw ateński") -> dict:
    subject = api.post("/api/subjects", json={"name": name, "language": "pl"})
    assert subject.status_code == 201, subject.text
    subject_id = subject.json()["id"]
    data = qa_csv(ROWS)
    checked = api.post(
        f"/api/subjects/{subject_id}/qa-import/preview", files={"file": ("ateny.csv", data)}
    )
    started = api.post(
        f"/api/subjects/{subject_id}/qa-import",
        files={"file": ("ateny.csv", data)},
        data={"fingerprint": checked.json()["fingerprint"]},
    )
    assert started.status_code == 202, started.text
    return {"subject": subject_id, "document": started.json()["document"]["id"], "data": data}


def rows(settings, sql: str) -> list[tuple]:
    engine = create_engine(settings.effective_database_url)
    with engine.connect() as conn:
        found = [tuple(r) for r in conn.execute(text(sql)).all()]
    engine.dispose()
    return found


def restore(api, path) -> None:
    preview = upload(api, path)
    assert preview.status_code == 200, preview.text
    result = apply(api, preview.json()["token"])
    assert result.status_code == 200, result.text


def delete_subject(api, subject_id: int) -> dict:
    preview = api.get(f"/api/subjects/{subject_id}/deletion-preview").json()
    deleted = api.delete(
        f"/api/subjects/{subject_id}",
        params={"confirm": "true", "fingerprint": preview["fingerprint"]},
    )
    assert deleted.status_code == 200, deleted.text
    return preview


def test_backup_and_restore_keep_the_set(api, settings, tmp_path):
    world = import_set(api)
    kept = tmp_path / "with-set.zip"
    shutil.copyfile(backup_path(settings, make_backup(api)), kept)
    delete_subject(api, world["subject"])
    assert rows(settings, "SELECT id FROM document") == []

    restore(api, kept)
    assert rows(settings, "SELECT kind FROM document") == [("qa",)]
    (stored,) = rows(settings, "SELECT stored_path FROM document_version")
    assert stored[0].endswith("v1.csv")
    assert (settings.data_dir / stored[0]).read_bytes() == world["data"]
    passages = rows(settings, "SELECT heading, text FROM source_passage ORDER BY ordinal")
    assert passages == [(q, a) for q, a, _ in ROWS]
    assert rows(settings, "SELECT title, origin FROM topic") == [("Ateny", "imported")]
    provenances = rows(settings, "SELECT provenance_json FROM question_version")
    assert len(provenances) == 2
    assert all(json.loads(p)["imported"] is True for (p,) in provenances)

    started = api.post(
        "/api/rounds",
        json={
            "subject_id": world["subject"],
            "config": {
                "feedback_timing": "practice",
                "question_count": 2,
                "scope": {"kind": "subject"},
                "source_policy": "materials",
            },
        },
    )
    assert started.status_code == 201, started.text


def test_restore_of_an_older_backup(api, settings, tmp_path):
    upload_book = api.post("/api/subjects", json={"name": "Historia", "language": "pl"})
    subject_id = upload_book.json()["id"]
    book = api.post(
        f"/api/subjects/{subject_id}/documents",
        files={"file": ("ateny.txt", "Ateny były demokracją. " * 40, "text/plain")},
    )
    assert book.status_code == 201, book.text
    good = tmp_path / "good.zip"
    shutil.copyfile(backup_path(settings, make_backup(api)), good)
    restore(api, older_backup(good, tmp_path))
    assert rows(settings, "SELECT kind FROM document") == [("book",)]
    assert api.get(f"/api/subjects/{subject_id}/documents").json()[0]["kind"] == "book"


def test_subject_deletion_removes_the_set(api, settings):
    world = import_set(api)
    folder = settings.data_dir / "documents" / f"subject-{world['subject']}"
    assert any(folder.rglob("v1.csv"))
    preview = delete_subject(api, world["subject"])
    assert (preview["documents"], preview["versions"], preview["passages"]) == (1, 1, 2)
    assert (preview["files"], preview["bytes"]) == (1, len(world["data"]))
    assert (preview["topics"], preview["questions"], preview["question_versions"]) == (1, 2, 2)
    for table in ("document", "document_version", "source_passage", "topic", "question_version"):
        assert rows(settings, f"SELECT * FROM {table}") == []
    assert not folder.exists()
