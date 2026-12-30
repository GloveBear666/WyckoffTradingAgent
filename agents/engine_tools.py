"""引擎直连工具 — 纯计算、不经 LLM，MCP 与 Agent 共用同一实现。"""

from __future__ import annotations

import dataclasses
import logging
from datetime import date, timedelta
from typing import Any

from agents.tool_context import ToolContext, get_credential

logger = logging.getLogger(__name__)


def market_regime() -> dict:
    """美股市况判定与动态阈值（SPY / IWM，TradingView 数据源）。"""
    try:
        from core.wyckoff_engine import FunnelConfig
        from integrations.data_source import fetch_index_hist
        from tools.market_regime import analyze_benchmark_and_tune_cfg

        end = date.today()
        start = end - timedelta(days=400)
        bench_df = fetch_index_hist("AMEX:SPY", start, end)
        smallcap_df = fetch_index_hist("AMEX:IWM", start, end)
        return analyze_benchmark_and_tune_cfg(bench_df, smallcap_df, FunnelConfig(), breadth=None)
    except Exception as e:
        logger.exception("market_regime error")
        return {"error": str(e)}


def wyckoff_diagnose(code: str) -> dict:
    """单股 Wyckoff 结构诊断：交易区间、触发信号、阶段与事件分类。"""
    try:
        from core.wyckoff_engine import FunnelConfig
        from core.wyckoff_events import classify_wyckoff_event
        from core.wyckoff_structure import detect_structure_triggers, identify_trading_range
        from integrations.stock_hist_repository import get_stock_hist, normalize_hist_df

        end = date.today()
        start = end - timedelta(days=500)
        raw = get_stock_hist(code, start, end)
        if raw is None or raw.empty:
            return {"error": f"无法获取 {code} 的行情数据"}

        df = normalize_hist_df(raw)
        cfg = FunnelConfig()
        tr = identify_trading_range(df, cfg)
        result = detect_structure_triggers([code], {code: df}, cfg)

        triggers = [
            trig_type
            for trig_type in ("spring", "sos", "lps", "evr")
            for sym, _score in result.triggers.get(trig_type, [])
            if sym == code
        ]
        stage = result.stage_map.get(code, "")
        return {
            "code": code,
            "trading_range": dataclasses.asdict(tr) if tr else None,
            "triggers": triggers,
            "stage": stage,
            # 阶段仅供诊断解读，不等于可执行决策。
            "stage_semantics": "diagnostic_only",
            "event": dataclasses.asdict(classify_wyckoff_event(triggers, stage=stage)),
        }
    except Exception as e:
        logger.exception("wyckoff_diagnose error")
        return {"error": str(e)}


def intraday_analysis(code: str, tool_context: ToolContext | None = None) -> dict:
    """盘中多周期分析（美股 & 加密货币）：VWAP 位置、5m/15m 趋势、量能分布、强度分（TradingView）。"""
    _ = tool_context
    try:
        from core.intraday_analysis import analyze_intraday
        from integrations.data_source_tradingview import fetch_intraday_tradingview

        df_1m = fetch_intraday_tradingview(code, period="1m", count=300)
        if df_1m is None or df_1m.empty:
            return {"error": f"{code} 无法获取分钟线数据，请检查 TradingView 订阅配置或代码格式"}
        df_5m = fetch_intraday_tradingview(code, period="5m", count=100)
        df_15m = fetch_intraday_tradingview(code, period="15m", count=50)
        return {"code": code, "source": "tradingview", **analyze_intraday(df_1m, df_5m, df_15m).to_dict()}
    except Exception as e:
        logger.exception("intraday_analysis error")
        return {"error": str(e)}


def intraday_rescue_check(code: str, tool_context: ToolContext | None = None) -> dict:
    """60m 结构救援评估（美股 & 加密货币）：平台突破、VWAP 收复、趋势确立（TradingView）。"""
    _ = tool_context
    try:
        from core.intraday_analysis import analyze_rescue_structure
        from integrations.data_source_tradingview import fetch_intraday_tradingview

        df_60m = fetch_intraday_tradingview(code, period="60m", count=100)
        if df_60m is None or df_60m.empty:
            return {"error": f"{code} 无法获取 60m 数据，请检查 TradingView 订阅配置或代码格式"}
        try:
            df_30m = fetch_intraday_tradingview(code, period="30m", count=100)
        except Exception:
            logger.debug("30m klines unavailable for %s", code, exc_info=True)
            df_30m = None
        return {"code": code, "source": "tradingview", **analyze_rescue_structure(df_60m, df_30m).to_dict()}
    except Exception as e:
        logger.exception("intraday_rescue_check error")
        return {"error": str(e)}
