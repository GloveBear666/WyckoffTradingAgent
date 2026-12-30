# Copyright (c) 2024-2026 youngcan. All Rights Reserved.
# 本代码仅供个人学习研究使用，未经授权不得用于商业目的。
# 商业授权请联系作者支付授权费用。

"""Unified stock-history facade for US Equities & Cryptocurrencies via TradingView."""

from __future__ import annotations

import logging
from datetime import date
from typing import Literal

import pandas as pd

import integrations.data_source_format
from integrations.data_source_tradingview import (
    assert_supported_symbol,
    fetch_stock_tradingview,
)
from integrations.index_data_source import fetch_index_hist as fetch_index_hist
from integrations.spot_snapshot import fetch_stock_spot_snapshot as fetch_stock_spot_snapshot
from integrations.spot_snapshot import load_spot_snapshot_map as load_spot_snapshot_map

logger = logging.getLogger(__name__)


def fetch_stock_hist(
    symbol: str,
    start: str | date,
    end: str | date,
    adjust: Literal["", "qfq", "hfq"] = "qfq",
) -> pd.DataFrame:
    clean_symbol = assert_supported_symbol(symbol)
    start_s = integrations.data_source_format.hist_date_text(start)
    end_s = integrations.data_source_format.hist_date_text(end)
    df = fetch_stock_tradingview(clean_symbol, start_s, end_s, str(adjust or "qfq"))
    return integrations.data_source_format.tag_source(df, "tradingview")
