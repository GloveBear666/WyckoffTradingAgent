"""Tests for TradingView US Stocks & Crypto adapter (and China A-share exclusion)."""

from __future__ import annotations

import pytest

from integrations.data_source_tradingview import (
    _extract_bars_from_packet,
    _rows_to_bar_dicts,
    _tv_pack,
    _tv_unpack,
    assert_supported_symbol,
    detect_tv_market,
    is_cn_ashare_symbol,
    normalize_tv_symbol,
)


def test_cn_ashare_symbols_are_rejected():
    for bad in ("600519", "000001.SZ", "601318.SH", "SSE:600519", "SZSE:300750", "00700.HK"):
        assert is_cn_ashare_symbol(bad) is True
        with pytest.raises(ValueError, match="美股与加密货币"):
            assert_supported_symbol(bad)


def test_us_and_crypto_symbol_normalization():
    assert detect_tv_market("AAPL") == "us"
    assert detect_tv_market("NVDA.US") == "us"
    assert detect_tv_market("BTCUSDT") == "crypto"
    assert detect_tv_market("BTC-USD") == "crypto"
    assert detect_tv_market("ETH/USDT") == "crypto"
    assert normalize_tv_symbol("AAPL.US", allow_network_lookup=False) == "NASDAQ:AAPL"
    assert normalize_tv_symbol("SPY", allow_network_lookup=False) == "AMEX:SPY"
    assert normalize_tv_symbol("BTC", allow_network_lookup=False) == "BINANCE:BTCUSDT"
    assert normalize_tv_symbol("BTC-USD", allow_network_lookup=False) == "COINBASE:BTCUSD"
    assert normalize_tv_symbol("BYBIT:SOLUSDT", allow_network_lookup=False) == "BYBIT:SOLUSDT"


def test_tv_frame_pack_unpack_and_bar_extraction():
    packed = _tv_pack("~h~1") + _tv_pack(
        '{"m":"timescale_update","p":["cs_1",{"sds_1":{"s":[{"v":[1735603200,100,105,98,104,1000]}]}}]}'
    )
    frames = _tv_unpack(packed)
    assert frames[0] == "~h~1"
    import json

    rows = _extract_bars_from_packet(json.loads(frames[1]))
    bars = _rows_to_bar_dicts(rows, intraday=False)
    assert len(bars) == 1
    assert bars[0]["close"] == 104.0
    assert bars[0]["date"] == "2024-12-31"


def test_tv_unpack_ignores_malformed_or_negative_lengths():
    assert _tv_unpack("~m~abc~m~hello") == []
    assert _tv_unpack("~m~-5~m~hello") == []


def test_unverified_fallback_not_cached_and_expanded_crypto_exchanges():
    from integrations import data_source_tradingview as tv

    with tv._SYMBOL_CACHE_LOCK:
        tv._SYMBOL_CACHE.pop("TESTNYSE", None)
    assert normalize_tv_symbol("TESTNYSE", allow_network_lookup=False) == "NASDAQ:TESTNYSE"
    with tv._SYMBOL_CACHE_LOCK:
        assert "TESTNYSE" not in tv._SYMBOL_CACHE
    assert detect_tv_market("MEXC:BTCUSDT") == "crypto"
    assert detect_tv_market("DERIBIT:BTC-PERP") == "crypto"


def test_fetch_tv_bars_merges_incremental_du_tick_without_wiping_history(monkeypatch):
    from integrations import data_source_tradingview as tv

    frames = [
        _tv_pack(
            '{"m":"timescale_update","p":["cs_1",{"sds_1":{"s":[{"v":[1735516800,100,102,99,101,500]},{"v":[1735603200,101,105,100,104,800]}]}}]}'
        ),
        _tv_pack('{"m":"du","p":["cs_1",{"sds_1":{"s":[{"v":[1735603200,101,106,100,105,900]}]}}]}'),
        _tv_pack('{"m":"series_completed","p":["cs_1","sds_1","streaming","s1",{}]}'),
    ]

    class FakeWs:
        def __init__(self, *_args, **_kwargs):
            self._idx = 0

        def send_text(self, _text):
            return None

        def recv_text(self, deadline=None):
            if self._idx >= len(frames):
                raise EOFError
            out = frames[self._idx]
            self._idx += 1
            return out

        def close(self):
            return None

    monkeypatch.setattr(tv, "_StdlibWsClient", FakeWs)
    monkeypatch.setattr(tv, "resolve_tv_auth_token", lambda force_refresh=False: "unauthorized_user_token")
    bars = tv.fetch_tv_bars("NASDAQ:AAPL", interval="1D", bars=50)
    assert len(bars) == 2
    assert bars[0]["close"] == 101.0
    assert bars[1]["close"] == 105.0
