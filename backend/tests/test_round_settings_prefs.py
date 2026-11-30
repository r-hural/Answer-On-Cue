"""The round-default preferences: GET / PUT /api/settings and the settings file."""

import pytest
from fastapi.testclient import TestClient
from test_round_settings_support import NEW_DEFAULTS, ROUND_ENV, clean_round_env

from app.config import APP_DIR, Settings, load_settings
from app.features.rounds.schemas import ExtensionConfig, FollowUpConfig
from app.main import create_app
from tests.conftest import local_client

CHANGED = {
    "round_read_aloud": False,
    "round_answer_start": "key",
    "round_feedback_timing": "exam",
    "round_type": "adaptive",
    "round_source_policy": "materials",
    "round_style": "open",
    "round_difficulty": "analysis",
    "round_follow_ups": False,
    "round_follow_up_prep_seconds": 0,
    "round_follow_up_answer_seconds": 90,
    "round_extension": True,
    "round_extension_count": 5,
    "round_immediate_repeat": False,
    "round_retry_round": False,
}
OLD = {"round_question_count": 10, "round_prep_seconds": 30, "round_answer_seconds": 120}


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    clean_round_env(monkeypatch)
    monkeypatch.delenv("AOC_DATA_DIR", raising=False)


@pytest.fixture
def app(tmp_path):
    settings = load_settings(
        data_dir=tmp_path / "data", frontend_dist=tmp_path / "dist", base_env_file=None
    )
    return create_app(settings)


@pytest.fixture
def client(app) -> TestClient:
    return local_client(app)


@pytest.fixture
def user_file(app):
    return app.state.settings.user_env_file


def _bounds(field) -> tuple[int, int]:
    ge = next(m.ge for m in field.metadata if getattr(m, "ge", None) is not None)
    le = next(m.le for m in field.metadata if getattr(m, "le", None) is not None)
    return ge, le


def test_new_defaults_in_preferences(client):
    body = client.get("/api/settings").json()
    for name, value in NEW_DEFAULTS.items():
        assert body[name] == value, name
    for name, value in OLD.items():
        assert body[name] == value, name


def test_defaults_equal_round_config_defaults_where_they_exist():
    fields = Settings.model_fields
    pairs = [
        (fields["round_follow_up_prep_seconds"], FollowUpConfig.model_fields["prep_seconds"]),
        (fields["round_follow_up_answer_seconds"], FollowUpConfig.model_fields["answer_seconds"]),
        (fields["round_extension_count"], ExtensionConfig.model_fields["question_count"]),
    ]
    for setting, config in pairs:
        assert _bounds(setting) == _bounds(config)
    assert _bounds(fields["round_follow_up_prep_seconds"]) == (0, 600)
    assert _bounds(fields["round_follow_up_answer_seconds"]) == (5, 600)
    assert _bounds(fields["round_extension_count"]) == (1, 10)


def test_put_writes_and_reloads(app, client, user_file):
    response = client.put("/api/settings", json=CHANGED)
    assert response.status_code == 200, response.text
    body = response.json()
    for name, value in CHANGED.items():
        assert body[name] == value, name
    text = user_file.read_text(encoding="utf-8")
    assert "AOC_ROUND_READ_ALOUD=false" in text
    assert "AOC_ROUND_ANSWER_START=key" in text
    assert "AOC_ROUND_EXTENSION=true" in text
    assert "AOC_ROUND_FOLLOW_UP_PREP_SECONDS=0" in text
    again = client.get("/api/settings").json()
    for name, value in {**CHANGED, **OLD}.items():
        assert again[name] == value, name
    assert app.state.settings.round_answer_start == "key"


def test_env_file_round_trip(client, user_file, tmp_path):
    assert client.put("/api/settings", json=CHANGED).status_code == 200
    second = create_app(
        load_settings(
            data_dir=tmp_path / "data", frontend_dist=tmp_path / "dist", base_env_file=None
        )
    )
    for name, value in CHANGED.items():
        assert getattr(second.state.settings, name) == value, name

    hand = tmp_path / "hand"
    hand.mkdir()
    (hand / "settings.env").write_text(
        "AOC_ROUND_READ_ALOUD=False\nAOC_ROUND_RETRY_ROUND=0\n", encoding="utf-8"
    )
    loaded = load_settings(data_dir=hand, base_env_file=None)
    assert (loaded.round_read_aloud, loaded.round_retry_round) == (False, False)


def test_partial_put_keeps_the_rest(client, user_file):
    response = client.put("/api/settings", json={"round_answer_start": "key"})
    assert response.status_code == 200, response.text
    lines = [line for line in user_file.read_text(encoding="utf-8").splitlines() if line]
    assert lines == ["AOC_ROUND_ANSWER_START=key"]
    body = client.get("/api/settings").json()
    for name, value in NEW_DEFAULTS.items():
        if name != "round_answer_start":
            assert body[name] == value, name


@pytest.mark.parametrize(
    "field, value",
    [
        ("round_answer_start", "voice"),
        ("round_feedback_timing", "later"),
        ("round_type", "extension"),
        ("round_type", "retry"),
        ("round_source_policy", "expanded"),
        ("round_style", "long"),
        ("round_difficulty", "hard"),
        ("round_follow_up_prep_seconds", -1),
        ("round_follow_up_prep_seconds", 601),
        ("round_follow_up_answer_seconds", 4),
        ("round_follow_up_answer_seconds", 601),
        ("round_extension_count", 0),
        ("round_extension_count", 11),
        ("round_read_aloud", "maybe"),
    ],
)
def test_invalid_values_422_file_unchanged(client, user_file, field, value):
    client.put("/api/settings", json={"voice_rate": 1.2})
    before = user_file.read_bytes()
    response = client.put("/api/settings", json={field: value})
    assert response.status_code == 422
    assert user_file.read_bytes() == before


def test_exam_with_answer_again_is_stored(client):
    response = client.put(
        "/api/settings",
        json={"round_feedback_timing": "exam", "round_immediate_repeat": True},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["round_feedback_timing"], body["round_immediate_repeat"]) == ("exam", True)


def test_put_needs_a_local_request(app, user_file):
    response = TestClient(app).put("/api/settings", json={"round_answer_start": "key"})
    assert response.status_code == 403
    assert not user_file.exists()


def test_environment_sets_a_new_field(monkeypatch):
    monkeypatch.setenv("AOC_ROUND_ANSWER_START", "key")
    settings = Settings(_env_file=None, base_env_file=None)
    assert settings.round_answer_start == "key"


def test_env_example_lists_every_round_setting(tmp_path):
    example = (APP_DIR.parent / "env-example.txt").read_text(encoding="utf-8")
    lines = [line for line in example.splitlines() if line.startswith("AOC_ROUND_")]
    for name in ROUND_ENV:
        assert any(line.startswith(f"{name}=") for line in lines), name
    (tmp_path / "settings.env").write_text("\n".join(lines) + "\n", encoding="utf-8")
    loaded = load_settings(data_dir=tmp_path, base_env_file=None)
    for name, value in {**NEW_DEFAULTS, **OLD}.items():
        assert getattr(loaded, name) == value, name
