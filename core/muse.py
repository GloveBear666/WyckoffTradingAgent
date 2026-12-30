"""Meta Muse (api.meta.ai) capability and request-policy definitions."""

from __future__ import annotations

from typing import Any, Literal
from urllib.parse import urlparse

MUSE_OFFICIAL_ORIGIN = "https://api.meta.ai"
MUSE_OFFICIAL_BASE_URL = f"{MUSE_OFFICIAL_ORIGIN}/v1"
MUSE_CONTEXT_WINDOW = 1_048_576
MUSE_AGENT_MAX_OUTPUT_TOKENS = 32_768
MUSE_REPORT_MAX_OUTPUT_TOKENS = 16_384
MUSE_DEFAULT_MODEL = "muse-spark-1.3"
MUSE_MODELS = (
    "muse-spark-1.3",
    "muse-wonder-1.0",
    "muse-ember-1.1",
)
MUSE_REASONING_LEVELS = ("minimal", "low", "medium", "high", "xhigh", "max")

MuseReasoningLevel = Literal["minimal", "low", "medium", "high", "xhigh", "max"]


def is_muse_model(model: str) -> bool:
    model_id = str(model or "").strip().lower()
    return model_id.startswith(("muse-spark", "muse-wonder", "muse-ember", "muse-"))


def is_official_muse_url(base_url: str) -> bool:
    try:
        parsed = urlparse(str(base_url or ""))
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme.lower() == "https"
        and (parsed.hostname or "").lower() == "api.meta.ai"
        and port in {None, 443}
    )


def default_muse_reasoning_level(model: str) -> MuseReasoningLevel:
    model_id = str(model or "").strip().lower()
    if model_id.startswith(("muse-wonder", "muse-ember")):
        return "max"
    return "high"


def normalize_muse_reasoning_level(
    value: str | None, *, model: str = "", default: MuseReasoningLevel | None = None
) -> MuseReasoningLevel:
    level = str(value or "").strip().lower()
    if level == "off":
        return "minimal"
    if level in MUSE_REASONING_LEVELS:
        return level  # type: ignore[return-value]
    return default or default_muse_reasoning_level(model)


def muse_chat_extra_body(level: str | None, *, model: str = "") -> dict[str, Any]:
    return {"reasoning_effort": normalize_muse_reasoning_level(level, model=model)}


def muse_responses_reasoning_body(level: str | None, *, model: str = "") -> dict[str, Any]:
    return {"reasoning": {"effort": normalize_muse_reasoning_level(level, model=model)}}
