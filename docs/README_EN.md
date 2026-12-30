<div align="center">

# Wyckoff Trading Agent — Self-Host Edition

**Self-Hosted Wyckoff Volume-Price Analysis for US Equities & Cryptocurrencies · TradingView · Google Gemini & Meta Muse**

[![Python](https://img.shields.io/badge/python-3.11+-blue.svg)](https://www.python.org/)
[![Node](https://img.shields.io/badge/node-20+-green.svg)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-AGPL--3.0-green.svg)](../LICENSE)

[中文](../README.md) | [Self-Host Guide](../SELFHOST.md) | [Architecture](ARCHITECTURE.md)

</div>

---

Fully self-hosted build with zero paywalls, zero affiliate links, zero third-party trackers, and zero mandatory cloud SaaS dependencies:

- **Markets**: US Equities, US ETFs (`NASDAQ:AAPL`, `NVDA`, `AMEX:SPY`, `NASDAQ:QQQ`), and Cryptocurrencies (`BINANCE:BTCUSDT`, `ETH-USD`, `SOLUSDT`). China A-shares and HK equities are excluded.
- **Market Data**: Powered directly by the **TradingView API** (works out of the box with public feeds, and supports your TradingView subscription cookies for authenticated access).
- **LLM Providers**: First-class **Google Gemini** (2.5 & 3.x with full thought-signature replay) and **Meta Muse** (`api.meta.ai/v1`: `muse-spark-1.3`, `muse-wonder-1.0`, `muse-ember-1.1`), plus OpenAI, DeepSeek, Anthropic, and custom self-hosted gateways.
- **Local Persistence**: Standalone Node.js server storing settings and portfolios in `data/selfhost/state.json` — no Supabase, Cloudflare, or Vercel required.

> Risk disclosure: Wyckoff Trading Agent is for educational, research, and informational use only. It does not provide investment advice or guarantee future performance.

---

## One-Click Docker Deploy

```bash
git clone https://github.com/GloveBear666/WyckoffTradingAgent.git
cd WyckoffTradingAgent
cp .env.selfhost.example .env
# Add GEMINI_API_KEY, MUSE_API_KEY, and optional TradingView session cookies
docker compose up -d --build
```

Open `http://127.0.0.1:8787`. If exposing publicly, configure a strong `SELFHOST_AUTH_TOKEN` and `ALLOWED_ORIGINS` behind Caddy or Nginx TLS.

---

## Windows One-Click Launch

- Double-click **`Start-Wyckoff.bat`** (or the Desktop shortcut **`Wyckoff Self-Host`**).
- Auto-creates `.env` from `.env.selfhost.example`, builds once, starts `http://127.0.0.1:8787`, and opens your browser.
- Run `Start-Wyckoff.bat -Dev` for Vite hot-reload (`http://localhost:5173`) while editing frontend code.

See [SELFHOST.md](../SELFHOST.md) for the complete environment variable reference.

## License

[AGPL-3.0](../LICENSE)
