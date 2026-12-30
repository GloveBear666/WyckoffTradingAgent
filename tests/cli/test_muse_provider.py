"""Tests for Meta Muse (api.meta.ai) model policy and CLI provider."""

from __future__ import annotations

from core.muse import (
    MUSE_CONTEXT_WINDOW,
    MUSE_DEFAULT_MODEL,
    MUSE_OFFICIAL_BASE_URL,
    default_muse_reasoning_level,
    is_muse_model,
    is_official_muse_url,
    muse_chat_extra_body,
    muse_responses_reasoning_body,
    normalize_muse_reasoning_level,
)


def test_muse_policy_defaults_and_url_checks():
    assert is_muse_model("muse-spark-1.3")
    assert is_muse_model("muse-wonder-1.0")
    assert is_muse_model("muse-ember-1.1")
    assert not is_muse_model("gpt-4o")
    assert is_official_muse_url(MUSE_OFFICIAL_BASE_URL)
    assert not is_official_muse_url("https://proxy.example.com/v1")
    assert default_muse_reasoning_level(MUSE_DEFAULT_MODEL) == "high"
    assert default_muse_reasoning_level("muse-wonder-1.0") == "max"
    assert MUSE_CONTEXT_WINDOW == 1_048_576


def test_muse_reasoning_bodies():
    assert normalize_muse_reasoning_level("off", model="muse-spark-1.3") == "minimal"
    assert normalize_muse_reasoning_level("xhigh", model="muse-spark-1.3") == "xhigh"
    assert muse_chat_extra_body("high", model="muse-spark-1.3") == {"reasoning_effort": "high"}
    assert muse_responses_reasoning_body("max", model="muse-wonder-1.0") == {"reasoning": {"effort": "max"}}
