"""A key start is measured like today's button start; the listening flag changes no metric."""

import pytest
from test_attempts_support import (
    FakeProviders,
    act,
    override_providers,
    post_answer,
    result,
    start_round,
)
from test_rounds_support import make_world
from test_topics_support import upgrade

from app.db.session import SessionLocal
from app.features.delivery.metrics import compute_answer_metrics
from app.features.delivery.schemas import ClientEvents
from app.features.languages.profiles import PROFILES
from app.features.recording.schemas import VadResult


@pytest.fixture
def db(settings):
    upgrade(settings.effective_database_url)
    with SessionLocal(settings.effective_database_url) as session:
        yield session


@pytest.fixture
def world(db):
    return make_world(db)


@pytest.fixture
def fake(client):
    fake = FakeProviders()
    override_providers(client.app, fake)
    return fake


def _events(reason: str) -> ClientEvents:
    return ClientEvents(
        question_ready_at=1000,
        question_shown_at=500,
        prep_end_at=6000,
        start_reason=reason,
        capture_start_at=6000,
        stopped_at=16000,
        pre_roll_ms=0,
    )


def _vad(intervals, duration=10000) -> VadResult:
    return VadResult(
        engine="test-vad",
        speech_intervals=intervals,
        speech_ms=sum(e - s for s, e in intervals),
        leading_silence_ms=intervals[0][0],
        trailing_silence_ms=duration - intervals[-1][1],
        duration_ms=duration,
    )


@pytest.mark.parametrize("reason", ["button", "timer"])
def test_key_start_measures_latency_in_the_recording(reason):
    metrics = compute_answer_metrics(
        _events(reason), _vad([(1800, 7000)]), None, profile=PROFILES["pl"]
    )
    assert metrics.speech_start_latency_ms == 1800
    assert metrics.total_response_latency_ms == metrics.preparation_used_ms + 1800
    assert "speech_start_latency_ms" not in metrics.unavailable
    assert "total_response_latency_ms" not in metrics.unavailable


def test_timer_start_is_the_same():
    button = compute_answer_metrics(
        _events("button"), _vad([(1800, 7000)]), None, profile=PROFILES["pl"]
    )
    timer = compute_answer_metrics(
        _events("timer"), _vad([(1800, 7000)]), None, profile=PROFILES["pl"]
    )
    assert timer.speech_start_latency_ms == button.speech_start_latency_ms == 1800
    assert timer.total_response_latency_ms == button.total_response_latency_ms


def _key_answer(client, world, *, listening: bool) -> tuple[int, int]:
    round_id = start_round(client, world, answer_start="key")["id"]
    act(client, round_id, "question_ready", "question")
    state = act(client, round_id, "start_answer", "preparation", start_reason="button")
    attempt_id = state["current_attempt"]["id"]
    act(client, round_id, "stop", "recording")
    post_answer(
        client, attempt_id, start_reason="button", pre_roll_ms=0, listening_available=listening
    )
    return round_id, attempt_id


def test_listening_flag_does_not_change_the_metrics(client, world, fake):
    _, with_mic = _key_answer(client, world, listening=True)
    _, without = _key_answer(client, world, listening=False)
    first, second = result(client, with_mic), result(client, without)
    assert first["status"] == second["status"] == "ready"
    latency = first["metrics"]["speech_start_latency_ms"]
    assert latency is not None
    assert second["metrics"]["speech_start_latency_ms"] == latency
    assert "speech_start_latency_ms" not in first["metrics"]["unavailable"]


def test_report_does_not_call_a_key_start_automatic(client, world, fake):
    round_id, _ = _key_answer(client, world, listening=True)
    response = client.get(f"/api/reports/rounds/{round_id}")
    assert response.status_code == 200, response.text
    assert response.json()["items"][0]["auto_start"] is False
