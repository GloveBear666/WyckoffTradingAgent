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


def test_fetch_tv_bars_supports_extended_session_and_10k_cap(monkeypatch):
    from integrations import data_source_tradingview as tv

    sent_packets: list[str] = []
    frames = [
        _tv_pack('{"m":"timescale_update","p":["cs_1",{"sds_1":{"s":[{"v":[1735603200,101,105,100,104,800]}]}}]}'),
        _tv_pack('{"m":"series_completed","p":["cs_1","sds_1","streaming","s1",{}]}'),
    ]

    class FakeWs:
        def __init__(self, *_args, **_kwargs):
            self._idx = 0

        def send_text(self, text):
            sent_packets.append(text)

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
    tv.fetch_tv_bars("NASDAQ:AAPL", interval="15m", bars=12000, session="extended")
    joined = "\n".join(sent_packets)
    assert '\\"session\\":\\"extended\\"' in joined
    assert ",10000," in joined


def test_tv_fundamentals_computes_true_ratios_and_preserves_native_fields(monkeypatch):
    from integrations import data_source_tradingview as tv

    def fake_post(_url, payload, timeout=12.0):
        vals_by_col = {
            "description": "Apple Inc.",
            "book_value_per_share_fq": 7.71,
            "debt_to_equity": 0.76,
            "free_cash_flow_margin_ttm": 28.4,
            "total_liabilities_fq": 292.0,
            "total_assets_fq": 404.0,
            "cash_f_operating_activities_ttm": 145.0,
            "total_revenue_ttm": 479.0,
            "fiscal_period_end_current": 1790726400,
            "earnings_release_date": 1793655000,
            "earnings_release_next_date": 1801742400,
            "relative_volume_intraday|5": 1.25,
            "premarket_close": 227.5,
        }
        return [{"s": "NASDAQ:AAPL", "d": [vals_by_col.get(c) for c in payload["columns"]]}]

    monkeypatch.setattr(tv, "_scanner_post", fake_post)
    result = tv.fetch_tv_fundamentals("NASDAQ:AAPL")
    assert result is not None
    assert result["debt_to_equity"] == 0.76
    assert result["bps"] == 7.71
    assert result["free_cash_flow_margin_ttm"] == 28.4
    assert result["debt_to_asset_ratio"] == 72.28
    assert result["operating_cash_to_revenue"] == 30.27
    assert result["period_end"] == "2026-09-30"
    assert result["announce_date"] == "2026-11-02"
    assert result["earnings_release_date"] == "2026-11-02"
    assert result["earnings_release_next_date"] is not None
    assert result["relative_volume_intraday"] == 1.25
    assert result["premarket_close"] == 227.5


def test_tv_market_overview_routes_global_symbols_and_computes_derived_metrics(monkeypatch):
    from integrations import data_source_tradingview as tv

    def fake_post(url, payload, timeout=12.0):
        sample = {
            "AMEX:SPY": 723.4,
            "AMEX:HYG": 75.58,
            "AMEX:LQD": 101.57,
            "BINANCE:BTCUSDT": 49200.0,
            "TVC:US10Y": 5.2,
            "TVC:US02Y": 4.98,
            "CRYPTOCAP:BTC.D": 55.9,
            "BINANCE:BTCUSDT.P": 49249.2,
        }
        out = []
        for t in payload["symbols"]["tickers"]:
            if t in sample and (
                (
                    url == tv.TV_SCANNER_GLOBAL
                    and t in {"TVC:US10Y", "TVC:US02Y", "CRYPTOCAP:BTC.D", "BINANCE:BTCUSDT.P"}
                )
                or (url == tv.TV_SCANNER_AMERICA and t in {"AMEX:SPY", "AMEX:HYG", "AMEX:LQD"})
                or (url == tv.TV_SCANNER_CRYPTO and t == "BINANCE:BTCUSDT")
            ):
                out.append({"s": t, "d": [t, t, 1, 1, 1, sample[t], 0.1, 10, 10]})
        return out

    monkeypatch.setattr(tv, "_scanner_post", fake_post)
    overview = tv.fetch_tv_market_overview()
    assert "US 10Y Yield" in overview["macro"]
    assert "BTC Dominance" in overview["crypto_structure"]
    assert overview["derived"]["yield_spread_10y_2y_bps"] == 22.0
    assert overview["derived"]["hyg_lqd_ratio"] == 0.7441
    assert overview["derived"]["btc_perp_basis_pct"] == 0.1


def test_tv_bars_routes_paid_plan_to_prodata_and_retries_on_redirect(monkeypatch):
    import base64
    import json

    from integrations import data_source_tradingview as tv

    def fake_jwt(plan: str) -> str:
        b = base64.urlsafe_b64encode(json.dumps({"plan": plan}).encode()).decode().rstrip("=")
        return f"hdr.{b}.sig"

    assert tv._resolve_tv_ws_host("unauthorized_user_token") == tv.TV_WS_HOST
    assert tv._resolve_tv_ws_host(fake_jwt("free")) == tv.TV_WS_HOST
    assert tv._resolve_tv_ws_host(fake_jwt("pro")) == tv.TV_PRO_WS_HOST

    connected_hosts: list[str] = []

    class RedirectThenOkWs:
        def __init__(self, host, *_args, **_kwargs):
            connected_hosts.append(host)
            self._frames = (
                [_tv_pack('{"m":"redirect_to_pro","p":[]}')]
                if host == tv.TV_WS_HOST
                else [
                    _tv_pack(
                        '{"m":"timescale_update","p":["cs_1",{"sds_1":{"s":[{"v":[1735603200,101,105,100,104,800]}]}}]}'
                    ),
                    _tv_pack('{"m":"series_completed","p":["cs_1","sds_1","streaming","s1",{}]}'),
                ]
            )
            self._idx = 0

        def send_text(self, _text):
            return None

        def recv_text(self, deadline=None):
            if self._idx >= len(self._frames):
                raise EOFError
            out = self._frames[self._idx]
            self._idx += 1
            return out

        def close(self):
            return None

    monkeypatch.setattr(tv, "_StdlibWsClient", RedirectThenOkWs)
    monkeypatch.setattr(tv, "resolve_tv_auth_token", lambda force_refresh=False: "opaque_non_jwt_pro_token")
    bars = tv.fetch_tv_bars("NASDAQ:AAPL", interval="1D", bars=50)
    assert connected_hosts == [tv.TV_WS_HOST, tv.TV_PRO_WS_HOST]
    assert len(bars) == 1
    assert bars[0]["close"] == 104.0
