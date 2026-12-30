"""Regression tests for security hardening and self-host US/Crypto core fixes."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

import pandas as pd

from agents.dashboard_tools import _user_id as dashboard_user_id
from agents.market_tools import resolve_market_history_index
from agents.report_artifact_tools import _user_id as report_user_id
from agents.tool_context import ToolContext
from agents.tool_security import validate_agent_command
from cli.scheduler import pending_check_minutes
from core.intraday_analysis import ensure_intraday_df
from core.portfolio_symbol import normalize_portfolio_code, portfolio_lot_size
from core.portfolio_valuation import calculate_portfolio_valuation
from integrations import portfolio_market_value
from utils.context_archive import restore_context_archive
from utils.http_security import redact_sensitive_text


def test_exec_command_blocks_interpreter_and_flag_bypasses(tmp_path: Path):
    for cmd in (
        'python -c"import os; print(1)"',
        "node --eval=process.exit(0)",
        "node -p1+1",
        "sort -o out.txt in.txt",
        "rg --pre=sh pattern .",
    ):
        res = validate_agent_command(cmd, cwd=tmp_path)
        assert isinstance(res, dict) and "error" in res, cmd

    assert isinstance(validate_agent_command("python --version", cwd=tmp_path), list)
    exports_dir = Path.home() / ".wyckoff" / "exports"
    traversal = validate_agent_command("cat ../wyckoff.json", cwd=exports_dir)
    assert isinstance(traversal, dict) and "error" in traversal


def test_redact_sensitive_text_masks_json_secrets_and_jwts():
    sample = (
        '{"api_key": "secret-val-999", "password": "my-password", '
        '"tradingview_session_id": "tvsid12345", '
        '"jwt": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.abcdefghijkl"}'
    )
    redacted = redact_sensitive_text(sample)
    assert "secret-val-999" not in redacted
    assert "my-password" not in redacted
    assert "tvsid12345" not in redacted
    assert "eyJhbGciOiJIUzI1NiJ9" not in redacted


def test_restore_context_archive_blocks_path_traversal(tmp_path: Path):
    secret = tmp_path / "secret.jsonl"
    secret.write_text('{"message": {"role": "user", "content": "top-secret"}}\n', encoding="utf-8")
    archive_root = tmp_path / "archives"
    archive_root.mkdir()
    assert restore_context_archive("archive://../secret", archive_dir=archive_root) == []
    assert restore_context_archive("archive://sess/..\\..\\secret", archive_dir=archive_root) == []


def test_tool_context_user_id_read_from_state():
    ctx = ToolContext(state={"user_id": "user-42"})
    assert report_user_id(ctx) == "user-42"
    assert dashboard_user_id(ctx) == "user-42"


def test_portfolio_marks_uses_fetch_tv_quotes_and_pct_chg(monkeypatch):
    monkeypatch.setattr(
        portfolio_market_value,
        "fetch_tv_quotes",
        lambda codes: {"NASDAQ:AAPL": {"close": 210.0, "pct_chg": 5.0}},
    )
    prices, prev_closes, rates = portfolio_market_value.load_portfolio_quote_marks(
        [{"code": "NASDAQ:AAPL", "shares": 10}]
    )
    assert prices["NASDAQ:AAPL"] == 210.0
    assert prev_closes["NASDAQ:AAPL"] == 200.0
    assert rates == {"USD": 1.0}


def test_market_history_defaults_to_spy_without_keyerror():
    key, symbol, _name = resolve_market_history_index("")
    assert key == "spy"
    assert symbol == "AMEX:SPY"
    fb_key, fb_sym, _ = resolve_market_history_index("nonexistent")
    assert fb_key == "spy"
    assert fb_sym == "AMEX:SPY"


def test_intraday_analysis_preserves_us_and_crypto_bars_past_cn_auction():
    ts = pd.date_range("2026-06-01 13:30:00+00:00", periods=10, freq="1min")
    df = pd.DataFrame(
        {
            "datetime": ts,
            "open": [100.0] * 10,
            "high": [101.0] * 10,
            "low": [99.0] * 10,
            "close": [100.5] * 10,
            "volume": [1000.0] * 10,
        }
    )
    df.attrs["market"] = "us"
    cleaned = ensure_intraday_df(df)
    assert len(cleaned) == 10


def test_portfolio_symbol_and_fractional_crypto_valuation():
    assert normalize_portfolio_code("NASDAQ:AAPL") == "NASDAQ:AAPL"
    assert normalize_portfolio_code("BINANCE:BTCUSDT") == "BINANCE:BTCUSDT"
    assert normalize_portfolio_code("BTCUSDT") == "BTCUSDT"
    assert portfolio_lot_size("BINANCE:BTCUSDT") == 1
    val = calculate_portfolio_valuation(
        1000.0,
        [{"code": "BINANCE:BTCUSDT", "shares": 0.25}],
        {"BINANCE:BTCUSDT": 80000.0},
        {"USD": 1.0},
    )
    assert val.positions_value == 20000.0
    assert val.total_equity == 21000.0


def test_scheduler_pending_check_minutes_handles_tick_drift():
    mins_fast = pending_check_minutes(datetime(2026, 6, 1, 9, 24, 0, 500000), datetime(2026, 6, 1, 9, 25, 0, 300000))
    assert [m.strftime("%H:%M") for m in mins_fast] == ["09:25"]
    mins_slow = pending_check_minutes(datetime(2026, 6, 1, 9, 24, 59, 900000), datetime(2026, 6, 1, 9, 26, 0, 100000))
    assert [m.strftime("%H:%M") for m in mins_slow] == ["09:25", "09:26"]
