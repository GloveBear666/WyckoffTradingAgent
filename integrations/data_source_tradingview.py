"""TradingView market data adapter for US Equities & Cryptocurrencies (excludes China A-shares).

Uses:
1. TradingView Scanner HTTP API (scanner.tradingview.com/america/scan & /crypto/scan) for quotes,
   fundamentals, market overview, and screening.
2. TradingView Symbol Search HTTP API (symbol-search.tradingview.com/symbol_search/v3/).
3. Stdlib TLS RFC6455 WebSocket client (wss://data.tradingview.com/socket.io/websocket) for
   historical daily/weekly/intraday OHLCV bars, supporting user TradingView subscription cookies
   (TRADINGVIEW_SESSION_ID + optional TRADINGVIEW_SESSION_ID_SIGN, or TRADINGVIEW_AUTH_TOKEN).
"""

from __future__ import annotations

import base64
import json
import logging
import os
import random
import re
import socket
import ssl
import string
import struct
import threading
import time
from datetime import UTC, date, datetime
from typing import Any, Literal

import requests

logger = logging.getLogger(__name__)

TV_WS_HOST = "data.tradingview.com"
TV_PRO_WS_HOST = "prodata.tradingview.com"
TV_WS_PATH = "/socket.io/websocket?from=chart%2F&type=chart"
TV_ORIGIN = "https://www.tradingview.com"
TV_SCANNER_AMERICA = "https://scanner.tradingview.com/america/scan"
TV_SCANNER_CRYPTO = "https://scanner.tradingview.com/crypto/scan"
TV_SCANNER_GLOBAL = "https://scanner.tradingview.com/global/scan"
TV_MAX_BARS = 10000
TV_SYMBOL_SEARCH = "https://symbol-search.tradingview.com/symbol_search/v3/"
TV_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36"

_CN_EXCHANGES = frozenset({"SSE", "SZSE", "BSE", "SHSE", "SH", "SZ", "BJ", "HKEX", "HK"})
_US_EXCHANGES = frozenset({"NASDAQ", "NYSE", "AMEX", "ARCA", "BATS", "CBOE", "TVC", "SP", "DJ"})
_CRYPTO_EXCHANGES = frozenset(
    {
        "BINANCE",
        "COINBASE",
        "BYBIT",
        "OKX",
        "KRAKEN",
        "BITSTAMP",
        "BITFINEX",
        "KUCOIN",
        "CRYPTOCAP",
        "MEXC",
        "GATEIO",
        "DERIBIT",
        "HTX",
        "BITGET",
        "CRYPTO",
    }
)
_KNOWN_CRYPTO_BASES = frozenset(
    {
        "BTC",
        "ETH",
        "SOL",
        "BNB",
        "XRP",
        "ADA",
        "DOGE",
        "AVAX",
        "DOT",
        "LINK",
        "LTC",
        "BCH",
        "SUI",
        "TON",
        "TRX",
        "ARB",
        "OP",
        "ATOM",
        "UNI",
        "NEAR",
        "APT",
        "FIL",
        "PEPE",
        "SHIB",
        "AAVE",
        "HYPE",
        "TAO",
        "RENDER",
        "MATIC",
        "POL",
        "ICP",
        "ETC",
        "XLM",
        "HBAR",
        "INJ",
    }
)
_US_EXCHANGE_HINTS = {
    "SPY": "AMEX",
    "IWM": "AMEX",
    "DIA": "AMEX",
    "GLD": "AMEX",
    "SLV": "AMEX",
    "XLK": "AMEX",
    "XLF": "AMEX",
    "XLE": "AMEX",
    "XLV": "AMEX",
    "TLT": "NASDAQ",
    "QQQ": "NASDAQ",
    "TQQQ": "NASDAQ",
    "AAPL": "NASDAQ",
    "MSFT": "NASDAQ",
    "NVDA": "NASDAQ",
    "AMZN": "NASDAQ",
    "GOOGL": "NASDAQ",
    "GOOG": "NASDAQ",
    "META": "NASDAQ",
    "TSLA": "NASDAQ",
    "AVGO": "NASDAQ",
    "AMD": "NASDAQ",
    "NFLX": "NASDAQ",
    "COST": "NASDAQ",
    "COIN": "NASDAQ",
    "MSTR": "NASDAQ",
    "PLTR": "NASDAQ",
    "BRK.B": "NYSE",
    "JPM": "NYSE",
    "V": "NYSE",
    "MA": "NYSE",
    "UNH": "NYSE",
    "XOM": "NYSE",
    "WMT": "NYSE",
    "LLY": "NYSE",
    "ORCL": "NYSE",
    "CRM": "NYSE",
    "TSM": "NYSE",
    "BABA": "NYSE",
    "VIX": "TVC",
    "DXY": "TVC",
    "US10Y": "TVC",
    "SPX": "SP",
    "NDX": "NASDAQ",
}
_INTERVAL_MAP = {
    "1m": "1",
    "1": "1",
    "3m": "3",
    "5m": "5",
    "5": "5",
    "15m": "15",
    "15": "15",
    "30m": "30",
    "30": "30",
    "45m": "45",
    "60m": "60",
    "1h": "60",
    "60": "60",
    "2h": "120",
    "4h": "240",
    "1d": "1D",
    "d": "1D",
    "1D": "1D",
    "1w": "1W",
    "w": "1W",
    "1W": "1W",
    "1M": "1M",
}
_TV_AUTH_LOCK = threading.Lock()
_TV_AUTH_CACHE: tuple[str, str, float] = ("", "", 0.0)
_SYMBOL_CACHE_LOCK = threading.Lock()
_SYMBOL_CACHE: dict[str, str] = {}
_SYMBOL_CACHE_MAX = 2048
_MAX_WS_HEADER_BYTES = 64 * 1024
_MAX_WS_FRAME_BYTES = 16 * 1024 * 1024
_AUTH_TOKEN_RE = re.compile(r'"auth_token"\s*:\s*"([^"]+)"')
_CN_ASHARE_RE = re.compile(r"^(?:\d{6}(?:\.(?:SH|SZ|BJ))?|(?:SSE|SZSE|BSE):\d{6})$", re.I)


def is_cn_ashare_symbol(raw: str) -> bool:
    text = str(raw or "").strip().upper()
    if not text:
        return False
    if _CN_ASHARE_RE.match(text):
        return True
    if ":" in text and text.split(":", 1)[0] in _CN_EXCHANGES:
        return True
    return text.endswith((".SH", ".SZ", ".BJ", ".HK"))


def assert_supported_symbol(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        raise ValueError("标的代码不能为空")
    if is_cn_ashare_symbol(text):
        raise ValueError(f"当前系统已限定为美股与加密货币，不支持中国 A 股/港股标的: {text}")
    return text


def detect_tv_market(raw: str) -> Literal["us", "crypto"]:
    text = assert_supported_symbol(raw).upper()
    if ":" in text:
        ex = text.split(":", 1)[0]
        if ex in _CRYPTO_EXCHANGES:
            return "crypto"
        return "us"
    if text.endswith(".CRYPTO") or "/" in text or "-USD" in text or "-USDT" in text:
        return "crypto"
    if text.endswith(".US"):
        return "us"
    if text in _KNOWN_CRYPTO_BASES:
        return "crypto"
    if len(text) >= 6 and text.endswith(("USDT", "USDC", "BUSD")):
        return "crypto"
    return "us"


def _cache_symbol(key: str, resolved: str) -> None:
    with _SYMBOL_CACHE_LOCK:
        if len(_SYMBOL_CACHE) >= _SYMBOL_CACHE_MAX:
            _SYMBOL_CACHE.clear()
        _SYMBOL_CACHE[key] = resolved


def normalize_tv_symbol(raw: str, *, allow_network_lookup: bool = True) -> str:
    """Normalize US stock or Crypto code into TradingView `EXCHANGE:SYMBOL` format."""
    text = assert_supported_symbol(raw).upper().replace(" ", "")
    if ":" in text:
        return text
    with _SYMBOL_CACHE_LOCK:
        cached = _SYMBOL_CACHE.get(text)
    if cached:
        return cached

    market = detect_tv_market(text)
    if market == "crypto":
        resolved = _normalize_crypto_tv_symbol(text)
        _cache_symbol(text, resolved)
        return resolved

    ticker = text[:-3] if text.endswith(".US") else text
    if ticker in _US_EXCHANGE_HINTS:
        resolved = f"{_US_EXCHANGE_HINTS[ticker]}:{ticker}"
        _cache_symbol(text, resolved)
        return resolved

    if allow_network_lookup:
        found = _lookup_tv_exchange_symbol(ticker, market="us")
        if found:
            _cache_symbol(text, found)
            return found

    # Do not cache unverified NASDAQ fallback so NYSE tickers can resolve once lookup succeeds.
    return f"NASDAQ:{ticker}"


def _normalize_crypto_tv_symbol(text: str) -> str:
    clean = text[:-7] if text.endswith(".CRYPTO") else text
    if "-" in clean:
        base, quote = clean.split("-", 1)
        if quote == "USD":
            return f"COINBASE:{base}USD"
        return f"BINANCE:{base}{quote}"
    if "/" in clean:
        base, quote = clean.split("/", 1)
        return f"BINANCE:{base}{quote}"
    if clean in _KNOWN_CRYPTO_BASES:
        return f"BINANCE:{clean}USDT"
    return f"BINANCE:{clean}"


def _tv_session_cookies() -> tuple[str, str]:
    sid = os.getenv("TRADINGVIEW_SESSION_ID", "").strip()
    sign = os.getenv("TRADINGVIEW_SESSION_ID_SIGN", "").strip()
    if sid:
        return sid, sign
    try:
        from integrations.local_auth import load_config

        cfg = load_config()
        sid = str(cfg.get("tradingview_session_id", "") or "").strip()
        sign = str(cfg.get("tradingview_session_id_sign", "") or "").strip()
    except Exception:
        pass
    return sid, sign


def resolve_tv_auth_token(*, force_refresh: bool = False) -> str:
    """Resolve TradingView WebSocket auth_token from env token or subscription cookies."""
    direct = os.getenv("TRADINGVIEW_AUTH_TOKEN", "").strip()
    if direct:
        return direct
    sid, sign = _tv_session_cookies()
    if not sid:
        return "unauthorized_user_token"

    global _TV_AUTH_CACHE
    cache_key = f"{sid}:{sign}"
    with _TV_AUTH_LOCK:
        cached_key, token, ts = _TV_AUTH_CACHE
        if not force_refresh and cached_key == cache_key and token and (time.monotonic() - ts) < 1800:
            return token

    cookie = f"sessionid={sid}" + (f"; sessionid_sign={sign}" if sign else "")
    try:
        resp = requests.get(
            f"{TV_ORIGIN}/chart/",
            headers={"User-Agent": TV_USER_AGENT, "Cookie": cookie},
            timeout=12,
        )
        match = _AUTH_TOKEN_RE.search(resp.text or "")
        if match:
            resolved = match.group(1).strip()
            with _TV_AUTH_LOCK:
                _TV_AUTH_CACHE = (cache_key, resolved, time.monotonic())
            return resolved
    except Exception as exc:
        logger.warning("TradingView auth token exchange failed, using public token: %s", exc)
    return "unauthorized_user_token"


def _tv_pack(msg: str) -> str:
    return f"~m~{len(msg)}~m~{msg}"


def _tv_unpack(raw: str) -> list[str]:
    frames: list[str] = []
    idx = 0
    total = len(raw)
    while idx < total:
        if not raw.startswith("~m~", idx):
            break
        sep = raw.find("~m~", idx + 3)
        if sep == -1:
            break
        try:
            length = int(raw[idx + 3 : sep])
        except ValueError:
            break
        if length < 0:
            break
        start = sep + 3
        frames.append(raw[start : start + length])
        idx = start + length
    return frames


def _tv_json_packet(method: str, params: list[Any]) -> str:
    return _tv_pack(json.dumps({"m": method, "p": params}, separators=(",", ":")))


def _rand_session(prefix: str) -> str:
    chars = "".join(random.choices(string.ascii_lowercase + string.digits, k=12))
    return f"{prefix}_{chars}"


class _StdlibWsClient:
    """Minimal RFC6455 TLS WebSocket client using Python stdlib only."""

    def __init__(self, host: str, path: str, *, origin: str, timeout: float = 15.0) -> None:
        raw_sock = socket.create_connection((host, 443), timeout=timeout)
        self._sock: ssl.SSLSocket | None = None
        try:
            ctx = ssl.create_default_context()
            self._sock = ctx.wrap_socket(raw_sock, server_hostname=host)
            self._sock.settimeout(timeout)
            self._handshake(host, path, origin)
        except Exception:
            try:
                (self._sock or raw_sock).close()
            except Exception:
                pass
            raise

    def _handshake(self, host: str, path: str, origin: str) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}\r\n"
            f"Origin: {origin}\r\n"
            f"User-Agent: {TV_USER_AGENT}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        assert self._sock is not None
        self._sock.sendall(req.encode("ascii"))
        header_buf = b""
        while b"\r\n\r\n" not in header_buf:
            chunk = self._sock.recv(4096)
            if not chunk:
                raise ConnectionError("TradingView WebSocket handshake closed")
            header_buf += chunk
            if len(header_buf) > _MAX_WS_HEADER_BYTES:
                raise ConnectionError("TradingView WebSocket handshake header too large")
        status_line = header_buf.split(b"\r\n", 1)[0].decode("latin1")
        if "101" not in status_line:
            raise ConnectionError(f"TradingView WebSocket upgrade failed: {status_line}")
        self._leftover = header_buf.split(b"\r\n\r\n", 1)[1]

    def _read_exact(self, n: int) -> bytes:
        buf = bytearray()
        if self._leftover:
            take = min(n, len(self._leftover))
            buf.extend(self._leftover[:take])
            self._leftover = self._leftover[take:]
        while len(buf) < n:
            chunk = self._sock.recv(n - len(buf))
            if not chunk:
                raise EOFError("WebSocket closed")
            buf.extend(chunk)
        return bytes(buf)

    def send_text(self, text: str) -> None:
        payload = text.encode("utf-8")
        mask = os.urandom(4)
        length = len(payload)
        header = bytearray([0x81])
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self._sock.sendall(bytes(header) + mask + masked)

    def recv_text(self, deadline: float | None = None) -> str:
        fragments: list[bytes] = []
        total_bytes = 0
        while True:
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError("TradingView WebSocket read timed out")
            b1, b2 = self._read_exact(2)
            fin = bool(b1 & 0x80)
            opcode = b1 & 0x0F
            masked = bool(b2 & 0x80)
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8))[0]
            if length > _MAX_WS_FRAME_BYTES or total_bytes + length > _MAX_WS_FRAME_BYTES:
                raise ConnectionError("TradingView WebSocket frame exceeded size limit")
            mask_key = self._read_exact(4) if masked else b""
            data = self._read_exact(length)
            if masked:
                data = bytes(b ^ mask_key[i % 4] for i, b in enumerate(data))
            if opcode == 0x8:
                raise EOFError("WebSocket close frame")
            if opcode == 0x9:
                self._send_pong(data)
                continue
            if opcode == 0xA:
                continue
            fragments.append(data)
            total_bytes += len(data)
            if fin:
                return b"".join(fragments).decode("utf-8", errors="replace")

    def _send_pong(self, payload: bytes) -> None:
        mask = os.urandom(4)
        header = bytes([0x8A, 0x80 | min(len(payload), 125)])
        body = payload[:125]
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(body))
        self._sock.sendall(header + mask + masked)

    def close(self) -> None:
        try:
            self._sock.close()
        except Exception:
            pass


def _extract_bars_from_packet(payload: dict[str, Any]) -> list[list[float]]:
    method = payload.get("m")
    params = payload.get("p")
    if method not in {"timescale_update", "du"} or not isinstance(params, list) or len(params) < 2:
        return []
    body = params[1]
    if not isinstance(body, dict):
        return []
    for series in body.values():
        if isinstance(series, dict) and isinstance(series.get("s"), list):
            rows = [item["v"] for item in series["s"] if isinstance(item, dict) and isinstance(item.get("v"), list)]
            if rows:
                return rows
    return []


def _extract_plan_from_token(token: str) -> str:
    parts = token.split(".")
    if len(parts) < 2:
        return ""
    try:
        padded = parts[1].replace("-", "+").replace("_", "/")
        padded += "=" * ((4 - len(padded) % 4) % 4)
        payload = json.loads(base64.b64decode(padded).decode("utf-8"))
        plan = payload.get("plan")
        return str(plan).strip() if isinstance(plan, str) else ""
    except Exception:
        return ""


def _resolve_tv_ws_host(auth_token: str) -> str:
    plan = _extract_plan_from_token(auth_token).lower()
    return TV_PRO_WS_HOST if plan and plan != "free" else TV_WS_HOST


def _fetch_tv_bars_from_host(
    ws_host: str,
    *,
    tv_symbol: str,
    tv_interval: str,
    count: int,
    auth_token: str,
    sym_spec: str,
    timeout: float,
) -> tuple[list[dict[str, Any]], bool]:
    session_id = _rand_session("cs")
    ws = _StdlibWsClient(ws_host, TV_WS_PATH, origin=TV_ORIGIN, timeout=timeout)
    deadline = time.monotonic() + timeout
    collected_by_ts: dict[float, list[float]] = {}
    intraday = tv_interval not in {"1D", "1W", "1M"}
    try:
        ws.send_text(_tv_json_packet("set_auth_token", [auth_token]))
        ws.send_text(_tv_json_packet("chart_create_session", [session_id, ""]))
        ws.send_text(_tv_json_packet("resolve_symbol", [session_id, "sds_sym_1", f"={sym_spec}"]))
        ws.send_text(_tv_json_packet("create_series", [session_id, "sds_1", "s1", "sds_sym_1", tv_interval, count, ""]))
        while time.monotonic() < deadline:
            raw = ws.recv_text(deadline=deadline)
            for frame in _tv_unpack(raw):
                if frame.startswith("~h~"):
                    ws.send_text(_tv_pack(frame))
                    continue
                if not frame.startswith("{"):
                    continue
                pkt = json.loads(frame)
                if pkt.get("m") == "redirect_to_pro":
                    return [], True
                if pkt.get("m") == "symbol_error":
                    raise RuntimeError(
                        f"TradingView 标的无效: {tv_symbol}（请填写股票代码如 GOOGL/NVDA 而非公司名称；若为付费交易所标的请检查订阅权限）"
                    )
                for row in _extract_bars_from_packet(pkt):
                    if len(row) >= 5:
                        collected_by_ts[float(row[0])] = row
                if pkt.get("m") == "series_completed":
                    return _rows_to_bar_dicts(list(collected_by_ts.values()), intraday=intraday), False
    except (EOFError, TimeoutError):
        pass
    finally:
        ws.close()
    return _rows_to_bar_dicts(list(collected_by_ts.values()), intraday=intraday), False


def fetch_tv_bars(
    symbol: str,
    *,
    interval: str = "1D",
    bars: int = 320,
    adjust: str = "splits",
    session: str = "regular",
    timeout: float = 15.0,
) -> list[dict[str, Any]]:
    """Fetch historical OHLCV bars from TradingView WebSocket for US stocks & crypto."""
    tv_symbol = normalize_tv_symbol(symbol)
    tv_interval = _INTERVAL_MAP.get(str(interval or "1D").strip(), "1D")
    count = max(10, min(int(bars or 320), TV_MAX_BARS))
    auth_token = resolve_tv_auth_token()
    sym_payload: dict[str, Any] = {"symbol": tv_symbol, "adjustment": adjust or "splits"}
    if session == "extended":
        sym_payload["session"] = "extended"
    sym_spec = json.dumps(sym_payload, separators=(",", ":"))
    host = _resolve_tv_ws_host(auth_token)
    rows, redirect_pro = _fetch_tv_bars_from_host(
        host,
        tv_symbol=tv_symbol,
        tv_interval=tv_interval,
        count=count,
        auth_token=auth_token,
        sym_spec=sym_spec,
        timeout=timeout,
    )
    if redirect_pro and host != TV_PRO_WS_HOST:
        rows, _ = _fetch_tv_bars_from_host(
            TV_PRO_WS_HOST,
            tv_symbol=tv_symbol,
            tv_interval=tv_interval,
            count=count,
            auth_token=auth_token,
            sym_spec=sym_spec,
            timeout=timeout,
        )
    if not rows:
        raise RuntimeError(f"TradingView 未返回 {tv_symbol} ({tv_interval}) 的 K 线数据")
    return rows


def _rows_to_bar_dicts(rows: list[list[float]], *, intraday: bool) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    prev_close: float | None = None
    for row in sorted(rows, key=lambda r: float(r[0])):
        if len(row) < 5:
            continue
        ts, o, h, l, c = (float(row[i]) for i in range(5))
        v = float(row[5]) if len(row) >= 6 and row[5] is not None else 0.0
        if c <= 0:
            continue
        dt = datetime.fromtimestamp(ts, tz=UTC)
        date_str = dt.strftime("%Y-%m-%d %H:%M:%S") if intraday else dt.strftime("%Y-%m-%d")
        pct = ((c - prev_close) / prev_close * 100.0) if prev_close and prev_close > 0 else 0.0
        prev_close = c
        out.append(
            {
                "timestamp": int(ts * 1000),
                "date": date_str,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "volume": v,
                "amount": c * v,
                "pct_chg": round(pct, 4),
            }
        )
    return out


def fetch_stock_tradingview(
    symbol: str,
    start: str | date,
    end: str | date,
    adjust: str = "qfq",
):
    """Fetch daily OHLCV DataFrame matching the codebase's standard Chinese/English column schema."""
    import pandas as pd

    start_s = _iso_date(start)
    end_s = _iso_date(end)
    start_dt = datetime.strptime(start_s, "%Y-%m-%d").date()
    end_dt = datetime.strptime(end_s, "%Y-%m-%d").date()
    span_days = max((date.today() - start_dt).days, (end_dt - start_dt).days, 30)
    bar_count = min(max(int(span_days * 1.1) + 30, 120), 2500)
    tv_adjust = "dividends" if adjust == "hfq" else "splits"
    records = fetch_tv_bars(symbol, interval="1D", bars=bar_count, adjust=tv_adjust)
    df = pd.DataFrame(records)
    if df.empty:
        raise RuntimeError(f"tradingview empty for {symbol}")
    df = df[(df["date"] >= start_s) & (df["date"] <= end_s)].reset_index(drop=True)
    if df.empty:
        raise RuntimeError(f"tradingview empty in range {start_s}..{end_s} for {symbol}")
    return df.rename(
        columns={
            "date": "日期",
            "open": "开盘",
            "high": "最高",
            "low": "最低",
            "close": "收盘",
            "volume": "成交量",
            "amount": "成交额",
            "pct_chg": "涨跌幅",
        }
    )


def fetch_intraday_tradingview(symbol: str, *, period: str = "1m", count: int = 200):
    import pandas as pd

    records = fetch_tv_bars(symbol, interval=period, bars=count)
    df = pd.DataFrame(records)
    if df.empty:
        return pd.DataFrame()
    df["datetime"] = pd.to_datetime(df["timestamp"], unit="ms", utc=True)
    df.attrs["market"] = detect_tv_market(symbol)
    return df


def _iso_date(value: str | date) -> str:
    if isinstance(value, date):
        return value.strftime("%Y-%m-%d")
    digits = re.sub(r"[^0-9]", "", str(value or ""))
    if len(digits) == 8:
        return f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}"
    return str(value)[:10]


def _scanner_post(url: str, payload: dict[str, Any], *, timeout: float = 12.0) -> list[dict[str, Any]]:
    resp = requests.post(
        url,
        json=payload,
        headers={"User-Agent": TV_USER_AGENT, "Origin": TV_ORIGIN, "Content-Type": "application/json"},
        timeout=timeout,
    )
    resp.raise_for_status()
    data = resp.json()
    return data.get("data", []) if isinstance(data, dict) else []


_GLOBAL_SCANNER_SYMBOLS = frozenset(
    {
        "TVC:DXY",
        "TVC:US10Y",
        "TVC:US02Y",
        "TVC:GOLD",
        "TVC:USOIL",
        "TVC:UKOIL",
        "SP:SPX",
        "CRYPTOCAP:BTC.D",
        "CRYPTOCAP:ETH.D",
        "CRYPTOCAP:USDT.D",
        "CRYPTOCAP:OTHERS.D",
        "CRYPTOCAP:TOTAL",
        "CRYPTOCAP:TOTAL2",
        "CRYPTOCAP:TOTAL3",
        "BINANCE:BTCUSDT.P",
    }
)


def _is_global_scanner_symbol(symbol: str) -> bool:
    return symbol in _GLOBAL_SCANNER_SYMBOLS or symbol.startswith("CRYPTOCAP:") or symbol.endswith(".P")


def _ratio_pct(num: Any, den: Any) -> float | None:
    try:
        n, d = float(num), float(den)
    except (TypeError, ValueError):
        return None
    if d <= 0:
        return None
    return round(n / d * 100.0, 2)


def _epoch_sec_to_iso_date(val: Any) -> str | None:
    try:
        ts = float(val)
    except (TypeError, ValueError):
        return None
    if ts <= 0:
        return None
    if ts > 1e12:
        ts /= 1000.0
    return datetime.fromtimestamp(ts, tz=UTC).strftime("%Y-%m-%d")


def fetch_tv_quotes(symbols: list[str]) -> dict[str, dict[str, Any]]:
    """Batch fetch live quotes for US stocks, macro benchmarks & Crypto via TradingView Scanner API."""
    us_map: dict[str, str] = {}
    crypto_map: dict[str, str] = {}
    global_map: dict[str, str] = {}
    for raw in symbols:
        tv_sym = normalize_tv_symbol(raw)
        if _is_global_scanner_symbol(tv_sym):
            global_map[tv_sym] = raw
        elif detect_tv_market(tv_sym) == "crypto":
            crypto_map[tv_sym] = raw
        else:
            us_map[tv_sym] = raw

    cols = ["name", "description", "open", "high", "low", "close", "change", "volume", "Value.Traded"]
    out: dict[str, dict[str, Any]] = {}
    for scanner_url, bucket in (
        (TV_SCANNER_AMERICA, us_map),
        (TV_SCANNER_CRYPTO, crypto_map),
        (TV_SCANNER_GLOBAL, global_map),
    ):
        if not bucket:
            continue
        rows = _scanner_post(scanner_url, {"symbols": {"tickers": list(bucket.keys())}, "columns": cols})
        for row in rows:
            ticker = str(row.get("s") or "")
            vals = row.get("d") or []
            if len(vals) < len(cols):
                continue
            item = dict(zip(cols, vals))
            out[ticker] = {
                "symbol": ticker,
                "name": item.get("description") or item.get("name") or ticker,
                "open": item.get("open"),
                "high": item.get("high"),
                "low": item.get("low"),
                "close": item.get("close"),
                "pct_chg": item.get("change"),
                "volume": item.get("volume"),
                "amount": item.get("Value.Traded"),
            }
    return out


_CRYPTO_FUNDAMENTAL_COLS = [
    "close",
    "change",
    "volume",
    "24h_vol|5",
    "market_cap_calc",
    "RSI",
    "ADX",
    "ATR",
    "Volatility.D",
    "Recommend.All",
    "relative_volume_10d_calc",
]
_US_FUNDAMENTAL_COLS = [
    "description",
    "sector",
    "industry",
    "close",
    "market_cap_basic",
    "float_shares_outstanding",
    "return_on_equity",
    "earnings_per_share_basic_ttm",
    "book_value_per_share_fq",
    "price_earnings_ttm",
    "total_revenue_yoy_growth_ttm",
    "net_income_yoy_growth_ttm",
    "gross_margin_ttm",
    "net_margin_ttm",
    "debt_to_equity",
    "free_cash_flow_margin_ttm",
    "total_liabilities_fq",
    "total_assets_fq",
    "cash_f_operating_activities_ttm",
    "total_revenue_ttm",
    "fiscal_period_end_current",
    "earnings_release_date",
    "earnings_release_next_date",
    "earnings_per_share_forecast_next_fq",
    "relative_volume_intraday|5",
    "relative_volume_10d_calc",
    "VWAP",
    "RSI",
    "ADX",
    "ATR",
    "premarket_close",
    "premarket_change",
    "premarket_volume",
    "postmarket_close",
    "postmarket_change",
    "postmarket_volume",
    "Recommend.All",
    "recommendation_mark",
    "price_target_1y",
    "price_target_median",
]
_OVERVIEW_BENCHMARKS = [
    "AMEX:SPY",
    "NASDAQ:QQQ",
    "AMEX:IWM",
    "TVC:VIX",
    "BINANCE:BTCUSDT",
    "BINANCE:ETHUSDT",
    "CRYPTOCAP:TOTAL",
]
_OVERVIEW_MACRO = [
    "NYSE:TRIN",
    "TVC:DXY",
    "TVC:US10Y",
    "TVC:US02Y",
    "AMEX:HYG",
    "AMEX:LQD",
    "NASDAQ:TLT",
    "AMEX:GLD",
    "TVC:USOIL",
]
_OVERVIEW_CRYPTO_STRUCTURE = [
    "BINANCE:BTCUSDT.P",
    "CRYPTOCAP:TOTAL2",
    "CRYPTOCAP:TOTAL3",
    "CRYPTOCAP:BTC.D",
    "CRYPTOCAP:ETH.D",
    "CRYPTOCAP:USDT.D",
]
_OVERVIEW_LABELS = {
    "AMEX:SPY": "S&P 500 (SPY)",
    "NASDAQ:QQQ": "Nasdaq 100 (QQQ)",
    "AMEX:IWM": "Russell 2000 (IWM)",
    "TVC:VIX": "CBOE VIX",
    "BINANCE:BTCUSDT": "Bitcoin (BTC/USDT)",
    "BINANCE:ETHUSDT": "Ethereum (ETH/USDT)",
    "CRYPTOCAP:TOTAL": "Crypto Total Market Cap",
    "NYSE:TRIN": "NYSE ARMS/TRIN",
    "TVC:DXY": "US Dollar Index (DXY)",
    "TVC:US10Y": "US 10Y Yield",
    "TVC:US02Y": "US 2Y Yield",
    "AMEX:HYG": "High Yield Credit (HYG)",
    "AMEX:LQD": "Investment Grade Credit (LQD)",
    "NASDAQ:TLT": "20Y+ Treasury (TLT)",
    "AMEX:GLD": "Gold (GLD)",
    "TVC:USOIL": "WTI Crude (USOIL)",
    "BINANCE:BTCUSDT.P": "BTC Perpetual (Binance)",
    "CRYPTOCAP:TOTAL2": "Crypto Cap ex BTC (TOTAL2)",
    "CRYPTOCAP:TOTAL3": "Altcoin Cap ex BTC/ETH (TOTAL3)",
    "CRYPTOCAP:BTC.D": "BTC Dominance",
    "CRYPTOCAP:ETH.D": "ETH Dominance",
    "CRYPTOCAP:USDT.D": "USDT Dominance",
}


def fetch_tv_fundamentals(symbol: str) -> dict[str, Any] | None:
    """Fetch US stock fundamentals/context or Crypto metrics from TradingView Scanner."""
    tv_sym = normalize_tv_symbol(symbol)
    if detect_tv_market(tv_sym) == "crypto":
        rows = _scanner_post(TV_SCANNER_CRYPTO, {"symbols": {"tickers": [tv_sym]}, "columns": _CRYPTO_FUNDAMENTAL_COLS})
        if not rows:
            return None
        vals = dict(zip(_CRYPTO_FUNDAMENTAL_COLS, rows[0].get("d") or []))
        return {
            "symbol": tv_sym,
            "market": "crypto",
            "close": vals.get("close"),
            "change_pct": vals.get("change"),
            "volume_24h": vals.get("24h_vol|5") or vals.get("volume"),
            "market_cap": vals.get("market_cap_calc"),
            "rsi": vals.get("RSI"),
            "adx": vals.get("ADX"),
            "atr": vals.get("ATR"),
            "volatility_d": vals.get("Volatility.D"),
            "recommend_all": vals.get("Recommend.All"),
            "relative_volume_10d": vals.get("relative_volume_10d_calc"),
        }
    rows = _scanner_post(TV_SCANNER_AMERICA, {"symbols": {"tickers": [tv_sym]}, "columns": _US_FUNDAMENTAL_COLS})
    if not rows:
        return None
    return _format_us_fundamentals(tv_sym, dict(zip(_US_FUNDAMENTAL_COLS, rows[0].get("d") or [])))


def _format_us_fundamentals(tv_sym: str, vals: dict[str, Any]) -> dict[str, Any]:
    return {
        "symbol": tv_sym,
        "name": vals.get("description"),
        "sector": vals.get("sector"),
        "industry": vals.get("industry"),
        "market_cap": vals.get("market_cap_basic"),
        "float_shares": vals.get("float_shares_outstanding"),
        "roe": vals.get("return_on_equity"),
        "eps_basic": vals.get("earnings_per_share_basic_ttm"),
        "bps": vals.get("book_value_per_share_fq"),
        "pe_ttm": vals.get("price_earnings_ttm"),
        "revenue_yoy": vals.get("total_revenue_yoy_growth_ttm"),
        "net_income_yoy": vals.get("net_income_yoy_growth_ttm"),
        "gross_margin": vals.get("gross_margin_ttm"),
        "net_margin": vals.get("net_margin_ttm"),
        "debt_to_equity": vals.get("debt_to_equity"),
        "free_cash_flow_margin_ttm": vals.get("free_cash_flow_margin_ttm"),
        "debt_to_asset_ratio": _ratio_pct(vals.get("total_liabilities_fq"), vals.get("total_assets_fq")),
        "operating_cash_to_revenue": _ratio_pct(
            vals.get("cash_f_operating_activities_ttm"), vals.get("total_revenue_ttm")
        ),
        "period_end": _epoch_sec_to_iso_date(vals.get("fiscal_period_end_current")),
        "announce_date": _epoch_sec_to_iso_date(vals.get("earnings_release_date")),
        "earnings_release_date": _epoch_sec_to_iso_date(vals.get("earnings_release_date")),
        "earnings_release_next_date": _epoch_sec_to_iso_date(vals.get("earnings_release_next_date")),
        "eps_forecast_next_fq": vals.get("earnings_per_share_forecast_next_fq"),
        "relative_volume_intraday": vals.get("relative_volume_intraday|5"),
        "relative_volume_10d": vals.get("relative_volume_10d_calc"),
        "vwap": vals.get("VWAP"),
        "rsi": vals.get("RSI"),
        "adx": vals.get("ADX"),
        "atr": vals.get("ATR"),
        "premarket_close": vals.get("premarket_close"),
        "premarket_change": vals.get("premarket_change"),
        "premarket_volume": vals.get("premarket_volume"),
        "postmarket_close": vals.get("postmarket_close"),
        "postmarket_change": vals.get("postmarket_change"),
        "postmarket_volume": vals.get("postmarket_volume"),
        "recommend_all": vals.get("Recommend.All"),
        "recommendation_mark": vals.get("recommendation_mark"),
        "price_target_1y": vals.get("price_target_1y"),
        "price_target_median": vals.get("price_target_median"),
    }


def _pick_overview_bucket(quotes: dict[str, dict[str, Any]], syms: list[str]) -> dict[str, dict[str, Any]]:
    return {_OVERVIEW_LABELS[sym]: {**quotes[sym], "symbol": sym} for sym in syms if sym in quotes}


def fetch_tv_market_overview() -> dict[str, Any]:
    """Fetch live US equity, macro liquidity & Crypto structure snapshot via TradingView Scanner."""
    quotes = fetch_tv_quotes(_OVERVIEW_BENCHMARKS + _OVERVIEW_MACRO + _OVERVIEW_CRYPTO_STRUCTURE)
    us10y = (quotes.get("TVC:US10Y") or {}).get("close")
    us02y = (quotes.get("TVC:US02Y") or {}).get("close")
    hyg = (quotes.get("AMEX:HYG") or {}).get("close")
    lqd = (quotes.get("AMEX:LQD") or {}).get("close")
    btc_spot = (quotes.get("BINANCE:BTCUSDT") or {}).get("close")
    btc_perp = (quotes.get("BINANCE:BTCUSDT.P") or {}).get("close")
    return {
        "indices": _pick_overview_bucket(quotes, _OVERVIEW_BENCHMARKS),
        "macro": _pick_overview_bucket(quotes, _OVERVIEW_MACRO),
        "crypto_structure": _pick_overview_bucket(quotes, _OVERVIEW_CRYPTO_STRUCTURE),
        "derived": {
            "yield_spread_10y_2y_bps": round((us10y - us02y) * 100.0, 1)
            if us10y is not None and us02y is not None
            else None,
            "hyg_lqd_ratio": round(hyg / lqd, 4) if hyg is not None and lqd not in (None, 0) else None,
            "btc_perp_basis_pct": round((btc_perp - btc_spot) / btc_spot * 100.0, 3)
            if btc_perp is not None and btc_spot not in (None, 0)
            else None,
        },
        "source": "tradingview",
        "trade_date": datetime.now(UTC).strftime("%Y-%m-%d"),
        "markets": ["us", "crypto"],
    }


def fetch_tv_us_metadata(limit: int = 500) -> tuple[dict[str, str], dict[str, float], dict[str, float]]:
    """Fetch top US equities sector, market cap (USD), and float shares from TradingView America Scanner."""
    cols = ["name", "sector", "market_cap_basic", "float_shares_outstanding"]
    payload = {
        "columns": cols,
        "sort": {"sortBy": "market_cap_basic", "sortOrder": "desc"},
        "range": [0, max(1, min(int(limit), 2000))],
        "filter": [{"left": "type", "operation": "in_range", "right": ["stock", "dr"]}],
    }
    rows = _scanner_post(TV_SCANNER_AMERICA, payload)
    sector_map: dict[str, str] = {}
    cap_map: dict[str, float] = {}
    float_map: dict[str, float] = {}
    for row in rows:
        vals = row.get("d") or []
        if len(vals) < 4:
            continue
        ticker = str(vals[0] or "").strip().upper()
        if not ticker:
            continue
        if vals[1]:
            sector_map[ticker] = str(vals[1])
        if vals[2] is not None:
            # Convert USD market cap into 1e8 units (亿元 / $100M) to align with wyckoff_engine thresholds.
            cap_map[ticker] = round(float(vals[2]) / 1e8, 4)
        if vals[3] is not None:
            float_map[ticker] = float(vals[3])
    return sector_map, cap_map, float_map


def search_tv_symbols(keyword: str, *, limit: int = 10) -> list[dict[str, Any]]:
    """Search US stocks and Cryptocurrencies via TradingView Symbol Search (excludes China A-shares)."""
    q = str(keyword or "").strip()
    if not q:
        return []
    resp = requests.get(
        TV_SYMBOL_SEARCH,
        params={"text": q, "hl": "0", "lang": "en", "domain": "production"},
        headers={"User-Agent": TV_USER_AGENT, "Origin": TV_ORIGIN},
        timeout=10,
    )
    resp.raise_for_status()
    data = resp.json()
    items = data.get("symbols", []) if isinstance(data, dict) else []
    results: list[dict[str, Any]] = []
    for item in items:
        ex = str(item.get("exchange") or "").upper()
        sym = str(item.get("symbol") or "").upper()
        sym_type = str(item.get("type") or "").lower()
        if not sym or ex in _CN_EXCHANGES:
            continue
        if sym_type == "crypto" or ex in _CRYPTO_EXCHANGES:
            market = "crypto"
        elif ex in _US_EXCHANGES and sym_type in {"stock", "fund", "dr", "index"}:
            market = "us"
        else:
            continue
        full_sym = f"{ex}:{sym}" if ex else sym
        results.append(
            {
                "code": full_sym,
                "symbol": full_sym,
                "ticker": sym,
                "exchange": ex,
                "name": str(item.get("description") or sym),
                "market": market,
                "asset_type": sym_type,
                "currency": str(item.get("currency_code") or "USD"),
            }
        )
        if len(results) >= limit:
            break
    return results


def _lookup_tv_exchange_symbol(ticker: str, *, market: Literal["us", "crypto"]) -> str | None:
    try:
        matches = search_tv_symbols(ticker, limit=8)
        for item in matches:
            if item["market"] == market and item["ticker"] == ticker:
                return item["symbol"]
        for item in matches:
            if item["market"] == market:
                return item["symbol"]
    except Exception:
        logger.debug("TradingView symbol lookup failed for %s", ticker, exc_info=True)
    return None
