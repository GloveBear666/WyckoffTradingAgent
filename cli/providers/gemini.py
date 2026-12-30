"""Gemini Provider — google-genai SDK 实现（支持 Gemini 2.5 / 3.x、自定义代理与思考控制）。"""

from __future__ import annotations

import base64
import json
import re
import uuid
from collections.abc import Generator
from typing import Any

from google import genai
from google.genai import types

from cli.providers.base import LLMProvider

_B64_PREFIX = "b64:"
_GEMINI3_RE = re.compile(r"gemini-3", re.I)
_GEMINI25_RE = re.compile(r"gemini-2\.5", re.I)
_GEMINI25_BUDGETS = {
    "off": 0,
    "minimal": 512,
    "low": 1024,
    "medium": 8192,
    "high": 24576,
    "xhigh": 32768,
    "max": 32768,
}
_GEMINI3_LEVELS = {"minimal", "low", "medium", "high", "xhigh"}
_UNSUPPORTED_SCHEMA_KEYS = frozenset({"$schema", "additionalProperties"})


def _encode_thought_signature(sig: Any) -> str | None:
    if sig is None:
        return None
    if isinstance(sig, bytes):
        return _B64_PREFIX + base64.b64encode(sig).decode("ascii")
    if isinstance(sig, str) and sig:
        return sig
    return None


def _decode_thought_signature(sig: Any) -> bytes | None:
    if sig is None:
        return None
    if isinstance(sig, bytes):
        return sig
    if isinstance(sig, str) and sig:
        if sig.startswith(_B64_PREFIX):
            try:
                return base64.b64decode(sig[len(_B64_PREFIX) :])
            except ValueError:
                return sig.encode("utf-8")
        return sig.encode("utf-8")
    return None


def tool_call_dict_from_part(part: Any, *, call_id: str | None = None) -> dict[str, Any]:
    """从 Gemini Part 提取统一 tool_call 结构，保留 JSON 安全的 thought_signature。"""
    fc = part.function_call
    call: dict[str, Any] = {
        "id": call_id or getattr(fc, "id", None) or uuid.uuid4().hex[:12],
        "name": fc.name,
        "args": dict(fc.args) if fc.args else {},
    }
    sig = _encode_thought_signature(getattr(part, "thought_signature", None))
    if sig is not None:
        call["thought_signature"] = sig
    return call


def _gemini_usage_field(usage_meta: Any, name: str) -> int | None:
    if usage_meta is None:
        return None
    fields_set = getattr(usage_meta, "model_fields_set", None)
    if isinstance(fields_set, (set, frozenset)) and name not in fields_set:
        return None
    value = getattr(usage_meta, name, None)
    if value is None:
        return None
    return int(value or 0)


def _gemini_usage_event(usage_meta: Any) -> dict[str, Any]:
    event: dict[str, Any] = {
        "type": "usage",
        "input_tokens": _gemini_usage_field(usage_meta, "prompt_token_count") or 0,
        "output_tokens": _gemini_usage_field(usage_meta, "candidates_token_count") or 0,
    }
    cached = _gemini_usage_field(usage_meta, "cached_content_token_count")
    if cached is not None:
        event["cache_read_tokens"] = cached
    written = _gemini_usage_field(usage_meta, "cache_tokens_input")
    if written is not None:
        event["cache_write_tokens"] = written
    return event


def function_call_part_from_tool_call(tc: dict[str, Any]) -> types.Part:
    """将统一 tool_call 转回 Gemini Part，回传原始 bytes thought_signature。"""
    kwargs: dict[str, Any] = {
        "function_call": types.FunctionCall(
            name=tc["name"],
            args=tc.get("args") or {},
        ),
    }
    sig = _decode_thought_signature(tc.get("thought_signature"))
    if sig is not None:
        kwargs["thought_signature"] = sig
    return types.Part(**kwargs)


def build_gemini_thinking_config(model: str, thinking_level: str) -> types.ThinkingConfig | None:
    """区分 Gemini 3 (thinking_level) 与 Gemini 2.5 (thinking_budget)，避免 400 INVALID_ARGUMENT。"""
    level = str(thinking_level or "").strip().lower()
    if not level:
        return None
    if _GEMINI3_RE.search(model):
        if level == "off":
            return types.ThinkingConfig(thinking_level="minimal", include_thoughts=False)
        mapped = "xhigh" if level == "max" else (level if level in _GEMINI3_LEVELS else "high")
        return types.ThinkingConfig(thinking_level=mapped, include_thoughts=True)
    if _GEMINI25_RE.search(model):
        budget = _GEMINI25_BUDGETS.get(level, 8192)
        return types.ThinkingConfig(thinking_budget=budget, include_thoughts=budget > 0)
    return None


def _sanitize_schema(obj: Any) -> Any:
    if isinstance(obj, list):
        return [_sanitize_schema(item) for item in obj]
    if not isinstance(obj, dict):
        return obj
    cleaned: dict[str, Any] = {}
    for key, value in obj.items():
        if key in _UNSUPPORTED_SCHEMA_KEYS:
            continue
        cleaned[key] = _sanitize_schema(value)
    return cleaned


def _tool_response_part(msg: dict[str, Any]) -> types.Part:
    result = msg.get("content")
    if isinstance(result, str):
        try:
            result = json.loads(result)
        except (json.JSONDecodeError, TypeError):
            result = {"result": result}
    if not isinstance(result, dict):
        result = {"result": result}
    return types.Part(
        function_response=types.FunctionResponse(
            name=msg.get("name", "unknown"),
            response=result,
        )
    )


class GeminiProvider(LLMProvider):
    """通过 google-genai SDK 调用 Gemini 模型。"""

    context_window = 1_000_000

    def __init__(
        self,
        api_key: str,
        model: str = "gemini-2.5-flash",
        base_url: str = "",
        thinking_level: str = "",
    ):
        clean_base = str(base_url or "").strip().rstrip("/")
        if clean_base.endswith("/v1beta/openai"):
            clean_base = clean_base[: -len("/v1beta/openai")]
        http_options = {"base_url": clean_base} if clean_base else None
        self._client = (
            genai.Client(api_key=api_key, http_options=http_options) if http_options else genai.Client(api_key=api_key)
        )
        self._model = model or "gemini-2.5-flash"
        self._thinking_level = str(thinking_level or "").strip().lower()

    @property
    def name(self) -> str:
        return f"Gemini ({self._model})"

    def _build_config(self, tools: list[dict[str, Any]], system_prompt: str) -> types.GenerateContentConfig:
        kwargs: dict[str, Any] = {
            "system_instruction": system_prompt or None,
            "tools": self._build_tools(tools) if tools else None,
        }
        thinking_cfg = build_gemini_thinking_config(self._model, self._thinking_level)
        if thinking_cfg is not None:
            kwargs["thinking_config"] = thinking_cfg
        return types.GenerateContentConfig(**kwargs)

    def chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        system_prompt: str = "",
    ) -> dict[str, Any]:
        contents = self._build_contents(messages)
        config = self._build_config(tools, system_prompt)
        response = self._client.models.generate_content(
            model=self._model,
            contents=contents,
            config=config,
        )
        return self._parse_response(response)

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        system_prompt: str = "",
    ) -> Generator[dict[str, Any], None, None]:
        contents = self._build_contents(messages)
        config = self._build_config(tools, system_prompt)

        text_buf = ""
        tool_calls = []
        usage_meta = None
        finish_reason = ""

        for chunk in self._client.models.generate_content_stream(
            model=self._model,
            contents=contents,
            config=config,
        ):
            um = getattr(chunk, "usage_metadata", None)
            if um is not None:
                usage_meta = um
            if not chunk.candidates:
                continue
            candidate = chunk.candidates[0]
            raw_finish = getattr(candidate, "finish_reason", None)
            if raw_finish is not None:
                finish_reason = str(getattr(raw_finish, "name", raw_finish))
            parts = getattr(getattr(candidate, "content", None), "parts", None) or []
            for part in parts:
                if part.function_call:
                    tool_calls.append(tool_call_dict_from_part(part))
                elif getattr(part, "thought", False) and part.text:
                    yield {"type": "thinking_delta", "text": part.text}
                elif part.text:
                    text_buf += part.text
                    yield {"type": "text_delta", "text": part.text}

        if tool_calls:
            yield {"type": "tool_calls", "tool_calls": tool_calls, "text": text_buf}

        yield _gemini_usage_event(usage_meta)
        if finish_reason:
            reason = "length" if "MAX_TOKEN" in finish_reason.upper() else finish_reason
            yield {"type": "finish", "reason": reason}

    def _build_contents(self, messages: list[dict]) -> list[types.Content]:
        """将统一消息格式转为 Gemini Content 列表，连续 tool 响应合并到同一个 user turn。"""
        contents: list[types.Content] = []
        pending_tool_parts: list[types.Part] = []

        def _flush_tools() -> None:
            if pending_tool_parts:
                contents.append(types.Content(role="user", parts=list(pending_tool_parts)))
                pending_tool_parts.clear()

        for msg in messages:
            role = msg["role"]
            if role == "tool":
                pending_tool_parts.append(_tool_response_part(msg))
                continue
            _flush_tools()
            if role == "user":
                contents.append(types.Content(role="user", parts=[types.Part.from_text(text=msg["content"])]))
            elif role == "assistant":
                parts: list[types.Part] = []
                if msg.get("content"):
                    parts.append(types.Part.from_text(text=msg["content"]))
                for tc in msg.get("tool_calls", []):
                    parts.append(function_call_part_from_tool_call(tc))
                if parts:
                    contents.append(types.Content(role="model", parts=parts))

        _flush_tools()
        return contents

    def _build_tools(self, tools: list[dict]) -> list[types.Tool]:
        declarations = []
        for t in tools:
            params = t.get("parameters", {})
            clean_params = _sanitize_schema(params) if params and params.get("properties") else None
            declarations.append(
                types.FunctionDeclaration(
                    name=t["name"],
                    description=t.get("description", ""),
                    parameters=clean_params,
                )
            )
        return [types.Tool(function_declarations=declarations)]

    def _parse_response(self, response) -> dict[str, Any]:
        if not response.candidates:
            return {"type": "text", "text": "(模型未返回内容)"}

        parts = getattr(getattr(response.candidates[0], "content", None), "parts", None) or []
        tool_calls = []
        text_parts = []

        for part in parts:
            if part.function_call:
                tool_calls.append(tool_call_dict_from_part(part))
            elif getattr(part, "thought", False):
                continue
            elif part.text:
                text_parts.append(part.text)

        if tool_calls:
            return {"type": "tool_calls", "tool_calls": tool_calls, "text": "".join(text_parts)}

        return {"type": "text", "text": "".join(text_parts)}
