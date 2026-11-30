"""Builders for the round settings tests (no tests here)."""

from test_adaptive_support import answer_item

from app.features.rounds.models import Round, RoundItem

ROUND_ENV = (
    "AOC_ROUND_QUESTION_COUNT",
    "AOC_ROUND_PREP_SECONDS",
    "AOC_ROUND_ANSWER_SECONDS",
    "AOC_ROUND_READ_ALOUD",
    "AOC_ROUND_ANSWER_START",
    "AOC_ROUND_FEEDBACK_TIMING",
    "AOC_ROUND_TYPE",
    "AOC_ROUND_SOURCE_POLICY",
    "AOC_ROUND_STYLE",
    "AOC_ROUND_DIFFICULTY",
    "AOC_ROUND_FOLLOW_UPS",
    "AOC_ROUND_FOLLOW_UP_PREP_SECONDS",
    "AOC_ROUND_FOLLOW_UP_ANSWER_SECONDS",
    "AOC_ROUND_EXTENSION",
    "AOC_ROUND_EXTENSION_COUNT",
    "AOC_ROUND_IMMEDIATE_REPEAT",
    "AOC_ROUND_RETRY_ROUND",
)

NEW_DEFAULTS = {
    "round_read_aloud": True,
    "round_answer_start": "speech",
    "round_feedback_timing": "practice",
    "round_type": "standard",
    "round_source_policy": "all",
    "round_style": "mixed",
    "round_difficulty": "mixed",
    "round_follow_ups": True,
    "round_follow_up_prep_seconds": 15,
    "round_follow_up_answer_seconds": 60,
    "round_extension": False,
    "round_extension_count": 3,
    "round_immediate_repeat": True,
    "round_retry_round": True,
}


def clean_round_env(monkeypatch) -> None:
    for name in ROUND_ENV:
        monkeypatch.delenv(name, raising=False)


def start_round(client, world, count: int, **config) -> int:
    """Creates a round on an adaptive-support world (style short, whole subject)."""
    config.setdefault("scope", {"kind": "subject"})
    config.setdefault("style", "short")
    body = {"subject_id": world.subject.id, "config": {"question_count": count, **config}}
    response = client.post("/api/rounds", json=body)
    assert response.status_code == 201, response.text
    return response.json()["id"]


def items_of(db, round_id: int) -> list[RoundItem]:
    return list(
        db.query(RoundItem).filter_by(round_id=round_id, role="main").order_by(RoundItem.ordinal)
    )


def finish(db, round_id: int, answers: list[dict], *, at) -> Round:
    """Answers the items in order (one dict of answer_item kwargs each), then closes the round."""
    for item, answer in zip(items_of(db, round_id), answers, strict=False):
        answer_item(db, item, at=at, **answer)
    db.expire_all()
    row = db.get(Round, round_id)
    row.status = "finished"
    row.phase = "summary"
    row.finished_at = at
    row.version += 1
    db.commit()
    return row
