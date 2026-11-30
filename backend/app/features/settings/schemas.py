from typing import Literal

from pydantic import BaseModel, ConfigDict

Provider = Literal["openai", "anthropic"]
VoiceProvider = Literal["piper", "azure_speech", "browser", "openai"]
AnswerStart = Literal["speech", "key"]
FeedbackTiming = Literal["practice", "exam"]
RoundType = Literal["standard", "adaptive"]
SourcePolicy = Literal["materials", "all"]
Style = Literal["short", "open", "mixed"]
Difficulty = Literal["recall", "apply", "analysis", "mixed"]


class Preferences(BaseModel):
    transcription_model: str
    generation_provider: Provider
    generation_model: str
    assessment_provider: Provider
    assessment_model: str
    voice_provider: VoiceProvider
    voice_name: str
    voice_rate: float
    factual_weights: tuple[int, int]
    factual_band_bounds: tuple[int, int, int]
    round_question_count: int
    round_prep_seconds: int
    round_answer_seconds: int
    round_read_aloud: bool = True
    round_answer_start: AnswerStart = "speech"
    round_feedback_timing: FeedbackTiming = "practice"
    round_type: RoundType = "standard"
    round_source_policy: SourcePolicy = "all"
    round_style: Style = "mixed"
    round_difficulty: Difficulty = "mixed"
    round_follow_ups: bool = True
    round_follow_up_prep_seconds: int = 15
    round_follow_up_answer_seconds: int = 60
    round_extension: bool = False
    round_extension_count: int = 3
    round_immediate_repeat: bool = True
    round_retry_round: bool = True
    spending_ceiling_usd: float = 0.0  # 0: no ceiling


class PreferencesPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    transcription_model: str | None = None
    generation_provider: Provider | None = None
    generation_model: str | None = None
    assessment_provider: Provider | None = None
    assessment_model: str | None = None
    voice_provider: VoiceProvider | None = None
    voice_name: str | None = None
    voice_rate: float | None = None
    factual_weights: tuple[int, int] | None = None
    factual_band_bounds: tuple[int, int, int] | None = None
    round_question_count: int | None = None
    round_prep_seconds: int | None = None
    round_answer_seconds: int | None = None
    round_read_aloud: bool | None = None
    round_answer_start: AnswerStart | None = None
    round_feedback_timing: FeedbackTiming | None = None
    round_type: RoundType | None = None
    round_source_policy: SourcePolicy | None = None
    round_style: Style | None = None
    round_difficulty: Difficulty | None = None
    round_follow_ups: bool | None = None
    round_follow_up_prep_seconds: int | None = None
    round_follow_up_answer_seconds: int | None = None
    round_extension: bool | None = None
    round_extension_count: int | None = None
    round_immediate_repeat: bool | None = None
    round_retry_round: bool | None = None
    spending_ceiling_usd: float | None = None  # 0 clears the ceiling
