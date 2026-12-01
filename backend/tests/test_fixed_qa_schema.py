from alembic import command
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect, text
from test_chapters_support import migration_config, raw_document, raw_subject
from test_topics_support import upgrade

from app.features.library.models import Document

BEFORE = "0016_content_languages"
HEAD = "0017_document_kind"


def test_single_head_is_0017(tmp_path):
    script = ScriptDirectory.from_config(migration_config(f"sqlite:///{tmp_path.as_posix()}/m.db"))
    assert script.get_heads() == [HEAD]
    assert script.get_revision(HEAD).down_revision == BEFORE


def test_existing_documents_become_books(tmp_path):
    url = f"sqlite:///{tmp_path.as_posix()}/m.db"
    cfg = migration_config(url)
    command.upgrade(cfg, BEFORE)
    engine = create_engine(url)
    with engine.begin() as conn:
        subject = raw_subject(conn, "Historia")
        document, _ = raw_document(conn, subject, "Grecja")
    command.upgrade(cfg, "head")
    with engine.begin() as conn:
        kind = conn.execute(
            text("SELECT kind FROM document WHERE id = :d"), {"d": document}
        ).scalar_one()
    assert kind == "book"
    columns = {c["name"]: c for c in inspect(create_engine(url)).get_columns("document")}
    assert columns["kind"]["nullable"] is False


def test_downgrade_drops_the_column(tmp_path):
    url = f"sqlite:///{tmp_path.as_posix()}/m.db"
    cfg = migration_config(url)
    command.upgrade(cfg, "head")
    engine = create_engine(url)
    with engine.begin() as conn:
        subject = raw_subject(conn, "Historia")
        document, _ = raw_document(conn, subject, "Grecja")
    command.downgrade(cfg, BEFORE)
    assert "kind" not in {c["name"] for c in inspect(create_engine(url)).get_columns("document")}
    with engine.begin() as conn:
        assert conn.execute(text("SELECT id FROM document")).scalars().all() == [document]


def _subject(client) -> int:
    upgrade(client.app.state.settings.effective_database_url)
    response = client.post(
        "/api/subjects", json={"name": "Historia", "description": None, "language": "pl"}
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_document_out_carries_the_kind(client, settings):
    subject_id = _subject(client)
    uploaded = client.post(
        f"/api/subjects/{subject_id}/documents",
        files={"file": ("a.txt", "Ateny były polis.".encode(), "text/plain")},
    )
    assert uploaded.status_code == 201, uploaded.text
    document_id = uploaded.json()["id"]
    assert uploaded.json()["kind"] == "book"

    def kinds() -> tuple[str, str]:
        listed = client.get(f"/api/subjects/{subject_id}/documents").json()
        return listed[0]["kind"], client.get(f"/api/documents/{document_id}").json()["kind"]

    assert kinds() == ("book", "book")
    from app.db.session import SessionLocal

    with SessionLocal(settings.effective_database_url) as session:
        session.get(Document, document_id).kind = "qa"
        session.commit()
    assert kinds() == ("qa", "qa")


def test_uploads_still_refuse_csv(client):
    subject_id = _subject(client)
    response = client.post(
        f"/api/subjects/{subject_id}/documents",
        files={"file": ("a.csv", b"question;answer\nCo to jest?;Nic.\n", "text/csv")},
    )
    assert response.status_code == 415
    assert response.json()["detail"] == "Supported formats: PDF, DOCX, TXT, MD."
