# Wyckoff Trading Agent — Self-Host Guide (US Stocks & Crypto)

Self-hosted build with zero paywalls, zero affiliate links, zero third-party trackers, and zero Supabase/Cloudflare SaaS requirements.

- **Markets**: US Equities & ETFs (`NASDAQ:AAPL`, `NVDA`, `AMEX:SPY`, `NASDAQ:QQQ`) and Cryptocurrencies (`BINANCE:BTCUSDT`, `ETH-USD`, `SOLUSDT`) via **TradingView API** (China A-shares excluded).
- **Models**: First-class **Google Gemini** (`gemini-2.5-*`, `gemini-3.x` with thought-signature replay) and **Meta Muse** (`api.meta.ai/v1`: `muse-spark-1.3`, `muse-wonder-1.0`, `muse-ember-1.1`).
- **Storage**: Local JSON file under `data/selfhost/state.json` (zero database setup required).

## 1. One-Click Docker Deploy (VPS / NAS / Server)

```bash
git clone https://github.com/GloveBear666/WyckoffTradingAgent.git
cd WyckoffTradingAgent
cp .env.selfhost.example .env
# Edit .env with GEMINI_API_KEY, MUSE_API_KEY, and TradingView session cookies
docker compose up -d --build
```

Open `http://127.0.0.1:8787` (or put behind Caddy/Nginx with HTTPS and set `SELFHOST_AUTH_TOKEN` + `ALLOWED_ORIGINS` in `.env`).

**One-click update & restart** (preserves `data/selfhost/`):
- **macOS**: Double-click **`Update-Wyckoff.command`**
- **Windows**: Double-click **`Update-Wyckoff.bat`**

Both scripts run `git pull --ff-only` followed by `docker compose up -d --build` (plain `docker restart` only restarts the old image without picking up code changes). Hard-refresh the browser (`Cmd+Shift+R` / `Ctrl+F5`) after updating.

## 2. Windows One-Click Launch (Local View & Edit)

- Double-click **`Start-Wyckoff.bat`** (or the Desktop shortcut **`Wyckoff Self-Host`**).
- First run auto-creates `.env` from `.env.selfhost.example`, installs/builds once, starts `http://127.0.0.1:8787`, and opens your browser.
- Subsequent runs detect code changes automatically and only rebuild modified parts.
- Run `Start-Wyckoff.bat -Dev` for Vite hot-reload (`http://localhost:5173`) while editing frontend code.
- Re-create the Desktop shortcut anytime with `powershell -ExecutionPolicy Bypass -File scripts/start-windows.ps1 -CreateShortcut`.

## 3. Configuration (`.env` or Web `/settings`)

| Variable | Purpose |
| :--- | :--- |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Google Gemini API key & default model (`gemini-2.5-flash` / `gemini-3.1-pro-preview`) |
| `MUSE_API_KEY`, `MUSE_MODEL` | Meta Muse API key & model (`muse-spark-1.3` / `muse-wonder-1.0` / `muse-ember-1.1`) |
| `TRADINGVIEW_SESSION_ID`, `TRADINGVIEW_SESSION_ID_SIGN` | Optional TradingView subscription cookies (from browser DevTools -> Application -> Cookies -> `tradingview.com`) |
| `TRADINGVIEW_WEBHOOK_SECRET` | Optional shared secret required for `POST /api/signals/webhook/tradingview` to ingest TradingView alerts into the local signal ledger |
| `SELFHOST_AUTH_TOKEN` | Recommended 32+ char bearer token when exposing beyond `127.0.0.1` |
| `ALLOWED_ORIGINS` | Comma-separated allowed origins when serving behind a reverse proxy |
