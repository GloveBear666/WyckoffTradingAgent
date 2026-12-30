"""Latest quote and USD valuation inputs for US Equities & Crypto portfolios via TradingView."""

from __future__ import annotations

from typing import Any

from integrations.data_source_tradingview import fetch_tv_quotes, normalize_tv_symbol


def load_portfolio_marks(
    positions: list[dict[str, Any]],
    _unused_api_key: str = "",
) -> tuple[dict[str, float], dict[str, float]]:
    prices, _prev_closes, rates = load_portfolio_quote_marks(positions, _unused_api_key)
    return prices, rates


def load_portfolio_quote_marks(
    positions: list[dict[str, Any]],
    _unused_api_key: str = "",
) -> tuple[dict[str, float], dict[str, float], dict[str, float]]:
    """最新价、昨收与计价汇率（美股与加密货币统一 USD 计价，通过 TradingView 获取）。"""
    codes = _position_codes(positions)
    if not codes:
        return {}, {}, {"USD": 1.0}
    quotes = fetch_tv_quotes(codes)
    prices: dict[str, float] = {}
    prev_closes: dict[str, float] = {}
    for code in codes:
        tv_sym = normalize_tv_symbol(code)
        row = quotes.get(tv_sym) or quotes.get(code) or {}
        close = float(row.get("close") or 0.0)
        change_pct = float(row.get("pct_chg") if row.get("pct_chg") is not None else (row.get("change_pct") or 0.0))
        prices[code] = close
        prev_closes[code] = round(close / (1.0 + change_pct / 100.0), 6) if close > 0 and change_pct != -100.0 else 0.0
    return prices, prev_closes, {"USD": 1.0}


def load_cny_rates(currencies: set[str]) -> dict[str, float]:
    return {currency: 1.0 for currency in currencies or {"USD"}}


def _position_codes(positions: list[dict[str, Any]]) -> list[str]:
    codes: set[str] = set()
    for row in positions:
        if float(row.get("shares", 0) or 0) <= 0:
            continue
        code = str(row.get("code", "") or "").strip().upper()
        if code:
            codes.add(code)
    return sorted(codes)
