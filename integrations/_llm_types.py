"""Shared LLM provider constants without importing provider SDKs."""

from __future__ import annotations

SUPPORTED_PROVIDERS = (
    "gemini",
    "muse",
    "openai",
    "openai_compatible",
    "deepseek",
    "claude",
    "anthropic",
    "qwen",
    "zhipu",
    "minimax",
    "volcengine",
    "longcat",
    "efficiency",
)

OPENAI_COMPATIBLE_BASE_URLS = {
    "muse": "https://api.meta.ai/v1",
    "openai": "https://api.openai.com/v1",
    "openai_compatible": "",
    "deepseek": "https://api.deepseek.com/v1",
    "qwen": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "zhipu": "https://open.bigmodel.cn/api/paas/v4",
    "minimax": "https://api.minimaxi.com/v1",
    "volcengine": "https://ark.cn-beijing.volces.com/api/v3",
    "longcat": "https://api.longcat.chat/openai",
    "efficiency": "",
}

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
GEMINI_MODELS = (
    DEFAULT_GEMINI_MODEL,
    "gemini-2.5-pro",
    "gemini-3-flash-preview",
    "gemini-3-pro-preview",
    "gemini-3.1-flash-lite-preview",
)
DEFAULT_MUSE_MODEL = "muse-spark-1.3"
MUSE_MODELS = (
    DEFAULT_MUSE_MODEL,
    "muse-wonder-1.0",
    "muse-ember-1.1",
)


def normalize_openai_compatible_base_url(base_url: str) -> str:
    return (base_url or "").strip().rstrip("/")


PROVIDER_LABELS: dict[str, str] = {
    "gemini": "Gemini (Google)",
    "muse": "Meta Muse (api.meta.ai)",
    "openai": "OpenAI",
    "openai_compatible": "OpenAI Compatible",
    "deepseek": "DeepSeek",
    "claude": "Claude (Anthropic)",
    "anthropic": "Anthropic",
    "qwen": "Qwen",
    "zhipu": "智谱",
    "minimax": "Minimax",
    "volcengine": "火山引擎",
    "longcat": "LongCat",
    "efficiency": "Efficiency（OpenAI兼容）",
}
