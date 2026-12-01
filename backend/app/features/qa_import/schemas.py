from typing import Literal

from pydantic import BaseModel, Field

from app.features.costs.schemas import JobEstimate
from app.features.library.schemas import DocumentOut


class QaRowOut(BaseModel):
    row: int
    question: str  # cut to 400 characters
    answer: str  # cut to 300 characters
    answer_chars: int
    topic: str | None
    status: Literal["ok", "problem", "duplicate"]
    problems: list[str] = Field(default_factory=list)
    duplicate_of_row: int | None = None
    duplicate_in_bank: bool = False


class QaTopicOut(BaseModel):
    title: str
    new: bool
    questions: int


class QaPreview(BaseModel):
    filename: str
    format: str  # "table" | "blocks"
    title: str
    rows_total: int
    importable: int
    rows: list[QaRowOut]
    topics: list[QaTopicOut]
    ignored_columns: list[str]
    ignored_lines: int
    estimate: JobEstimate
    fingerprint: str


class QaImportStarted(BaseModel):
    job_id: int
    document: DocumentOut
    imported: int
    skipped: int
