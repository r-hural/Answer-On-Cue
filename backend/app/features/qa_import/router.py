from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, UploadFile

from app.config import Settings, get_settings
from app.db.session import SessionDep
from app.features.jobs import service as jobs
from app.features.providers.registry import GenerationDep
from app.features.qa_import import service
from app.features.qa_import.parser import MAX_FILE_BYTES
from app.features.qa_import.schemas import QaImportStarted, QaPreview
from app.local_requests import require_local_request

router = APIRouter()

SettingsDep = Annotated[Settings, Depends(get_settings)]


def read_file(upload: UploadFile) -> bytes:
    """At most the limit plus one byte, so an oversized file is detected cheaply."""
    return upload.file.read(MAX_FILE_BYTES + 1)


@router.post(
    "/subjects/{subject_id}/qa-import/preview", dependencies=[Depends(require_local_request)]
)
def preview_import(
    subject_id: int,
    session: SessionDep,
    settings: SettingsDep,
    file: Annotated[UploadFile, File()],
    title: Annotated[str | None, Form()] = None,
    chapter_id: Annotated[int | None, Form()] = None,
    chapter_name: Annotated[str | None, Form()] = None,
) -> QaPreview:
    """Parses the file and reads the bank: nothing is stored, created or paid."""
    return service.preview(
        session,
        settings,
        subject_id,
        file.filename or "",
        read_file(file),
        title,
        chapter_id,
        chapter_name,
    )


@router.post(
    "/subjects/{subject_id}/qa-import",
    status_code=202,
    dependencies=[Depends(require_local_request)],
)
def start_import(
    subject_id: int,
    session: SessionDep,
    settings: SettingsDep,
    generator: GenerationDep,
    background: BackgroundTasks,
    file: Annotated[UploadFile, File()],
    fingerprint: Annotated[str, Form()],
    title: Annotated[str | None, Form()] = None,
    chapter_id: Annotated[int | None, Form()] = None,
    chapter_name: Annotated[str | None, Form()] = None,
) -> QaImportStarted:
    """Stores the set checked by the preview (the same file and fingerprint) and starts the
    questions.import job."""
    job, started = service.start_import(
        session,
        settings,
        subject_id,
        file.filename or "",
        read_file(file),
        title,
        chapter_id,
        chapter_name,
        fingerprint,
    )
    jobs.schedule(background, job, settings, generator)
    return started
