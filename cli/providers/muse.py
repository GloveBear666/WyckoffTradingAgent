"""Official Meta Muse provider over Meta Model API (OpenAI-compatible)."""

from __future__ import annotations

from typing import Any

from cli.providers.openai import OpenAIProvider
from core.muse import (
    MUSE_AGENT_MAX_OUTPUT_TOKENS,
    MUSE_CONTEXT_WINDOW,
    MUSE_DEFAULT_MODEL,
    MUSE_OFFICIAL_BASE_URL,
    is_muse_model,
    is_official_muse_url,
    muse_chat_extra_body,
    normalize_muse_reasoning_level,
)


class MuseProvider(OpenAIProvider):
    context_window = MUSE_CONTEXT_WINDOW

    def __init__(
        self,
        api_key: str,
        model: str = MUSE_DEFAULT_MODEL,
        base_url: str = MUSE_OFFICIAL_BASE_URL,
        thinking_level: str = "",
    ) -> None:
        resolved_base = (base_url or "").strip() or MUSE_OFFICIAL_BASE_URL
        resolved_model = (model or "").strip() or MUSE_DEFAULT_MODEL
        super().__init__(api_key=api_key, model=resolved_model, base_url=resolved_base)
        self._official_muse = is_official_muse_url(resolved_base) and is_muse_model(resolved_model)
        self.context_window = MUSE_CONTEXT_WINDOW if is_muse_model(resolved_model) else 128_000
        self._thinking_level = normalize_muse_reasoning_level(thinking_level, model=resolved_model)

    @property
    def name(self) -> str:
        return f"Muse ({self._model})"

    def _request_options(self) -> dict[str, Any]:
        if not self._official_muse:
            return super()._request_options()
        return {
            "max_tokens": MUSE_AGENT_MAX_OUTPUT_TOKENS,
            "extra_body": muse_chat_extra_body(self._thinking_level, model=self._model),
        }
