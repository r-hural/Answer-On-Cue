"""Reads a file of ready-made questions and answers: a CSV/TSV table or Q:/A: text blocks.

Pure: no database, no web framework, no file access. Every non-blank record becomes a row
(numbered from 1, the header not counted); a row that cannot be imported carries its problems
instead of being dropped.
"""

import csv
import io
import re
from dataclasses import dataclass

from app.features.questions.validation import TEXT_MAX, TEXT_MIN, normalize_text

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_ROWS = 500
ANSWER_MAX = 4000
TOPIC_MAX = 200
QA_EXTENSIONS = {
    ".csv": "text/csv",
    ".tsv": "text/tab-separated-values",
    ".txt": "text/plain",
    ".md": "text/markdown",
}
TABLE_EXTENSIONS = (".csv", ".tsv")
PROBLEMS = (
    "question_missing",
    "answer_missing",
    "question_short",
    "question_long",
    "answer_long",
    "topic_long",
)

UNSUPPORTED = "Supported formats: CSV, TSV, TXT, MD."
TOO_LARGE = "The file is too large (limit 2 MB)."
EMPTY_FILE = "The file is empty."
NOT_UTF8 = "The file is not UTF-8 text. Save it as UTF-8 (in Excel: CSV UTF-8) and choose it again."
MALFORMED = "The file could not be read as a table: a quoted cell is not closed (near row {row})."
NO_HEADER = "The first row must name the columns: question, answer and, optionally, topic."
NO_ROWS = "No questions were found in the file."
TOO_MANY = "The file has {count} questions; the limit is 500. Split it into smaller files."

DELIMITERS = (",", ";", "\t")  # a tie in the header line goes to the earlier one
COLUMNS = ("question", "answer", "topic")
# A part marker: optional "#" heading marks and "**" bold around "Q", "A" or "Topic" and its colon.
_MARKER = re.compile(
    r"^[ \t]*(?:#+[ \t]*)?(?:\*\*[ \t]*)?(q|a|topic)[ \t]*(?:\*\*[ \t]*)?:(?:[ \t]*\*\*)?",
    re.IGNORECASE,
)
_LINES = re.compile(r"[^\n]*\n|[^\n]+$")  # every line with its own line ending


@dataclass(frozen=True)
class ParsedRow:
    row: int
    question: str
    answer: str
    topic: str | None
    problems: tuple[str, ...]


@dataclass(frozen=True)
class ParsedFile:
    format: str  # "table" | "blocks"
    rows: list[ParsedRow]
    ignored_columns: list[str]
    ignored_lines: int


class QaFileError(Exception):
    def __init__(self, code: str, message: str) -> None:
        self.code = code
        self.message = message
        super().__init__(message)


def question_key(text: str) -> str:
    """Two questions are the same when their keys are equal (case, punctuation, spacing)."""
    return normalize_text(text)


def topic_key(title: str) -> str:
    return " ".join(title.split()).casefold()


def row_problems(question: str, answer: str, topic: str | None) -> tuple[str, ...]:
    problems = []
    if not question:
        problems.append("question_missing")
    elif len(question) < TEXT_MIN:
        problems.append("question_short")
    elif len(question) > TEXT_MAX:
        problems.append("question_long")
    if not answer:
        problems.append("answer_missing")
    elif len(answer) > ANSWER_MAX:
        problems.append("answer_long")
    if topic is not None and len(topic) > TOPIC_MAX:
        problems.append("topic_long")
    return tuple(problems)


def _row(number: int, question: str, answer: str, topic: str | None) -> ParsedRow:
    question, answer = question.strip(), answer.strip()
    topic = (topic or "").strip() or None
    return ParsedRow(number, question, answer, topic, row_problems(question, answer, topic))


def parse(data: bytes, extension: str) -> ParsedFile:
    extension = extension.lower()
    if extension not in QA_EXTENSIONS:
        raise QaFileError("unsupported", UNSUPPORTED)
    if len(data) > MAX_FILE_BYTES:
        raise QaFileError("too_large", TOO_LARGE)
    if not data:
        raise QaFileError("empty", EMPTY_FILE)
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise QaFileError("not_utf8", NOT_UTF8) from None
    if not text.strip():
        raise QaFileError("empty", EMPTY_FILE)
    parsed = _table(text, extension) if extension in TABLE_EXTENSIONS else _blocks(text)
    if not parsed.rows:
        raise QaFileError("no_rows", NO_ROWS)
    if len(parsed.rows) > MAX_ROWS:
        raise QaFileError("too_many", TOO_MANY.format(count=len(parsed.rows)))
    return parsed


# --- tables ------------------------------------------------------------------------------


def _delimiter(text: str, extension: str) -> str:
    if extension == ".tsv":
        return "\t"
    header = next((line for line in text.splitlines() if line.strip()), "")
    counts = [header.count(d) for d in DELIMITERS]
    return DELIMITERS[counts.index(max(counts))]


def _table(text: str, extension: str) -> ParsedFile:
    reader = csv.reader(
        io.StringIO(text, newline=""), delimiter=_delimiter(text, extension), strict=True
    )
    columns: dict[str, int] | None = None
    ignored: list[str] = []
    rows: list[ParsedRow] = []
    while True:
        try:
            record = next(reader)
        except StopIteration:
            break
        except csv.Error:
            # A quote never closed runs to the end of the file (strict mode refuses it), and a
            # cell past the field limit is refused too: never one giant row.
            raise QaFileError("malformed", MALFORMED.format(row=len(rows) + 1)) from None
        if not any(cell.strip() for cell in record):
            continue
        if columns is None:
            columns = {}
            for index, cell in enumerate(record):
                name = cell.strip()
                if name.casefold() in COLUMNS and name.casefold() not in columns:
                    columns[name.casefold()] = index
                elif name:
                    ignored.append(name)
            if "question" not in columns or "answer" not in columns:
                raise QaFileError("no_header", NO_HEADER)
            continue
        cells = {
            name: record[index] if index < len(record) else "" for name, index in columns.items()
        }
        rows.append(_row(len(rows) + 1, cells["question"], cells["answer"], cells.get("topic")))
    return ParsedFile("table", rows, ignored, 0)


# --- Q:/A: blocks ------------------------------------------------------------------------


def _blocks(text: str) -> ParsedFile:
    rows: list[ParsedRow] = []
    topic: str | None = None
    ignored = 0
    # The open row: its question lines, its answer lines (None until "A:") and its topic.
    current: dict | None = None

    def finish() -> None:
        nonlocal current
        if current is not None:
            answer = "".join(current["a"]) if current["a"] is not None else ""
            rows.append(_row(len(rows) + 1, "".join(current["q"]), answer, current["topic"]))
        current = None

    for line in _LINES.findall(text):
        match = _MARKER.match(line)
        if match is None:
            if current is not None:
                (current["a"] if current["a"] is not None else current["q"]).append(line)
            elif line.strip():
                ignored += 1
            continue
        marker, rest = match.group(1).casefold(), line[match.end() :]
        if marker == "q":
            finish()
            current = {"q": [rest], "a": None, "topic": topic}
        elif marker == "a":
            if current is None or current["a"] is not None:
                finish()  # an answer with no question before it is a row of its own
                current = {"q": [], "a": [rest], "topic": topic}
            else:
                current["a"] = [rest]
        else:
            finish()
            topic = rest.strip() or None
    finish()
    return ParsedFile("blocks", rows, [], ignored)
