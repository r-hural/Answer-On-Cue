"""The answer mode in the round snapshot: default, old snapshots, children, start reasons."""

import json
from datetime import UTC, datetime

import pytest
from pydantic import ValidationError
from test_adaptive_support import build_world
from test_attempts_support import act
from test_attempts_support import start_round as start_simple
from test_round_settings_support import finish, items_of, start_round
from test_rounds_support import make_world
from test_topics_support import upgrade

from app.db.session import SessionLocal
from app.features.rounds.models import Round
from app.features.rounds.schemas import RoundConfig, Scope

NOW = datetime(2026, 11, 30, 9, 0, tzinfo=UTC)
WEAK = {"band": "weak"}
GOOD = {"band": "good"}

# A snapshot as stored before the answer mode existed (every RoundConfig key of that time).
OLD_SNAPSHOT = json.dumps(
    {
        "round_type": "standard",
        "scope": {"kind": "subject", "topic_ids": [], "document_ids": [], "chapter_id": None},
        "source_policy": "all",
        "feedback_timing": "practice",
        "question_count": 2,
        "style": "mixed",
        "difficulty": "mixed",
        "prep_seconds": 30,
        "answer_seconds": 120,
        "question_audio": {"mode": "off", "provider": None, "voice": None, "rate": None},
        "follow_ups": {"enabled": True, "prep_seconds": 15, "answer_seconds": 60},
        "extension": {"enabled": False, "question_count": 3},
        "immediate_repeat": True,
        "retry_round": True,
        "band_bounds": [30, 60, 80],
        "factual_weights": [30, 50],
        "language": "pl",
    }
)


@pytest.fixture
def db(settings):
    upgrade(settings.effective_database_url)
    with SessionLocal(settings.effective_database_url) as session:
        yield session


def _create(client, world, **config):
    config.setdefault("scope", {"kind": "subject"})
    config.setdefault("question_count", 2)
    return client.post("/api/rounds", json={"subject_id": world["subject"].id, "config": config})


def test_default_is_speech():
    assert RoundConfig(scope=Scope(kind="subject")).answer_start == "speech"


def test_old_snapshot_parses_as_speech():
    stored = RoundConfig(scope=Scope(kind="subject"), answer_start="key").model_dump()
    del stored["answer_start"]
    assert RoundConfig.model_validate_json(json.dumps(stored)).answer_start == "speech"
    assert RoundConfig.model_validate_json(OLD_SNAPSHOT).answer_start == "speech"


def test_unknown_value_rejected(client, db):
    world = make_world(db)
    with pytest.raises(ValidationError):
        RoundConfig(scope=Scope(kind="subject"), answer_start="auto")
    assert _create(client, world, answer_start="auto").status_code == 422


def test_round_keeps_the_answer_mode(client, db):
    world = make_world(db)
    response = _create(client, world, answer_start="key")
    assert response.status_code == 201, response.text
    state = response.json()
    assert state["config"]["answer_start"] == "key"
    row = db.get(Round, state["id"])
    assert '"answer_start":"key"' in row.config_json.replace(" ", "")
    client.app.state.settings.round_answer_start = "speech"
    again = client.get(f"/api/rounds/{state['id']}").json()
    assert again["config"]["answer_start"] == "key"


@pytest.mark.parametrize("setting", ["speech", "key"])
def test_round_without_the_field_is_speech(client, db, setting):
    world = make_world(db)
    client.app.state.settings.round_answer_start = setting
    response = _create(client, world)
    assert response.status_code == 201, response.text
    assert response.json()["config"]["answer_start"] == "speech"


@pytest.mark.parametrize("mode", ["key", "speech"])
def test_retry_round_inherits(client, db, mode):
    world = build_world(db, per_objective=(3, 3, 3))
    round_id = start_round(client, world, 2, retry_round=True, answer_start=mode)
    finish(db, round_id, [WEAK, GOOD], at=NOW)
    response = client.post(f"/api/rounds/{round_id}/retry")
    assert response.status_code == 201, response.text
    child = response.json()
    assert child["config"]["round_type"] == "retry"
    assert child["config"]["answer_start"] == mode


def test_extension_round_inherits(client, db):
    world = build_world(db)
    round_id = start_round(
        client,
        world,
        3,
        extension={"enabled": True, "question_count": 3},
        answer_start="key",
    )
    bands = {0: WEAK, 1: GOOD, 2: GOOD}
    answers = [bands[world.objective_of(i.question_version_id)] for i in items_of(db, round_id)]
    finish(db, round_id, answers, at=NOW)
    response = client.post(f"/api/rounds/{round_id}/extension")
    assert response.status_code == 201, response.text
    child = response.json()
    assert child["config"]["round_type"] == "extension"
    assert child["config"]["answer_start"] == "key"


@pytest.mark.parametrize("reason", ["button", "timer"])
def test_key_round_takes_button_and_timer_starts(client, db, reason):
    world = make_world(db)
    round_id = start_simple(client, world, answer_start="key")["id"]
    act(client, round_id, "question_ready", "question")
    state = act(client, round_id, "start_answer", "preparation", start_reason=reason)
    assert state["phase"] == "recording"
    assert state["current_attempt"]["start_reason"] == reason
