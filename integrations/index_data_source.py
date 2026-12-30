"""Index/benchmark daily data source for US Equities & Crypto via TradingView."""

from __future__ import annotations

import logging
import os
import time
from datetime import date

import pandas as pd

from integrations.data_source_tradingview import assert_supported_symbol, fetch_stock_tradingview

logger = logging.getLogger(__name__)

_INDEX_ALIASES = {
    "spy": "AMEX:SPY",
    "spx": "SP:SPX",
    "qqq": "NASDAQ:QQQ",
    "ndx": "NASDAQ:NDX",
    "iwm": "AMEX:IWM",
    "dia": "AMEX:DIA",
    "vix": "TVC:VIX",
    "btc": "BINANCE:BTCUSDT",
    "btcusdt": "BINANCE:BTCUSDT",
    "eth": "BINANCE:ETHUSDT",
    "ethusdt": "BINANCE:ETHUSDT",
    "total": "CRYPTOCAP:TOTAL",
}


def fetch_index_hist(code: str, start: str | date, end: str | date) -> pd.DataFrame:
    raw = str(code or "").strip()
    resolved = _INDEX_ALIASES.get(raw.lower(), raw)
    assert_supported_symbol(resolved)
    attempts = max(int(os.getenv("INDEX_DATA_MAX_RETRIES", "3")), 1)
    backoff = max(float(os.getenv("INDEX_DATA_RETRY_BACKOFF_SECONDS", "1")), 0.0)
    last_err: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            df = fetch_stock_tradingview(resolved, start, end, adjust="qfq")
            return df.rename(
                columns={
                    "日期": "date",
                    "开盘": "open",
                    "最高": "high",
                    "最低": "low",
                    "收盘": "close",
                    "成交量": "volume",
                    "涨跌幅": "pct_chg",
                }
            )[["date", "open", "high", "low", "close", "volume", "pct_chg"]]
        except Exception as exc:
            last_err = exc
            if attempt < attempts and backoff > 0:
                time.sleep(backoff * attempt)
    raise RuntimeError(f"基准指数 {resolved} TradingView 拉取失败：{last_err}") from last_err
