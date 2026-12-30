"""Gemini provider tests: thought_signature JSON round-trip, thinking_config, base_url, tool batching."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from cli.providers.gemini import (
    GeminiProvider,
    build_gemini_thinking_config,
    function_call_part_from_tool_call,
    tool_call_dict_from_part,
)
from cli.providers.openai import _extract_text_tool_calls, _openai_tool_call_payload


def test_tool_call_dict_from_part_is_json_safe_and_round_trips_bytes():
    part = SimpleNamespace(
        function_call=SimpleNamespace(name="view_portfolio", args={}),
        thought_signature=b"sig-bytes-123",
    )
    call = tool_call_dict_from_part(part, call_id="call-1")
    assert call["id"] == "call-1"
    assert call["name"] == "view_portfolio"
    # Must be JSON-serializable for chat_log / diagnostic export
    serialized = json.dumps(call)
    restored = json.loads(serialized)
    part_back = function_call_part_from_tool_call(restored)
    assert part_back.function_call is not None
    assert part_back.function_call.name == "view_portfolio"
    assert part_back.thought_signature == b"sig-bytes-123"


def test_function_call_part_accepts_legacy_raw_bytes():
    tc = {"id": "call-1", "name": "view_portfolio", "args": {}, "thought_signature": b"raw-sig"}
    part = function_call_part_from_tool_call(tc)
    assert part.thought_signature == b"raw-sig"


def test_build_contents_batches_parallel_tool_responses():
    provider = GeminiProvider(api_key="test-key", model="gemini-3-flash-preview")
    contents = provider._build_contents(
        [
            {"role": "user", "content": "Analyze AAPL and BTCUSDT"},
            {
                "role": "assistant",
                "tool_calls": [
                    {"id": "c1", "name": "analyze_stock", "args": {"code": "AAPL"}, "thought_signature": b"sig-1"},
                    {"id": "c2", "name": "analyze_stock", "args": {"code": "BTCUSDT"}},
                ],
            },
            {"role": "tool", "name": "analyze_stock", "content": '{"symbol":"AAPL"}'},
            {"role": "tool", "name": "analyze_stock", "content": '{"symbol":"BTCUSDT"}'},
        ]
    )
    assert len(contents) == 3
    assert contents[1].parts[0].thought_signature == b"sig-1"
    # Consecutive tool messages must be merged into one user turn
    assert contents[2].role == "user"
    assert len(contents[2].parts) == 2


def test_thinking_config_distinguishes_gemini_3_and_25():
    cfg3 = build_gemini_thinking_config("gemini-3-pro-preview", "high")
    assert cfg3 is not None
    level = getattr(cfg3, "thinking_level", None)
    assert str(getattr(level, "value", level)).upper() == "HIGH"
    assert getattr(cfg3, "thinking_budget", None) is None

    cfg25 = build_gemini_thinking_config("gemini-2.5-flash", "low")
    assert cfg25 is not None
    assert getattr(cfg25, "thinking_budget", None) == 1024


def test_parse_response_excludes_thought_parts():
    provider = GeminiProvider(api_key="test-key", model="gemini-2.5-flash")
    resp = SimpleNamespace(
        candidates=[
            SimpleNamespace(
                content=SimpleNamespace(
                    parts=[
                        SimpleNamespace(function_call=None, thought=True, text="internal reasoning"),
                        SimpleNamespace(function_call=None, thought=False, text="final answer"),
                    ]
                )
            )
        ]
    )
    assert provider._parse_response(resp) == {"type": "text", "text": "final answer"}


def test_openai_tool_call_payload_preserves_extra_content():
    payload = _openai_tool_call_payload(
        {
            "id": "call-1",
            "name": "view_portfolio",
            "args": {},
            "extra_content": {"google": {"thought_signature": "abc"}},
        }
    )
    assert payload["extra_content"] == {"google": {"thought_signature": "abc"}}


def test_extract_text_tool_calls_removes_tagged_payload():
    text = 'before <tool_call>{"name":"view_portfolio","arguments":{}}</tool_call> after'
    tool_map, cleaned = _extract_text_tool_calls(text)
    assert cleaned == "before  after"
    assert tool_map[0]["name"] == "view_portfolio"


@pytest.mark.parametrize("thought_signature", [b"bytes-sig", "str-sig"])
def test_tool_call_dict_accepts_string_or_bytes_signature(thought_signature):
    part = SimpleNamespace(
        function_call=SimpleNamespace(name="x", args={"k": 1}),
        thought_signature=thought_signature,
    )
    call = tool_call_dict_from_part(part, call_id="c1")
    assert isinstance(call["thought_signature"], str)
