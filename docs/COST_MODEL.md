# Self-Host Cost Notes

This fork runs entirely in **self-host mode** with zero subscription paywalls, zero third-party SaaS hosting fees, and zero affiliate links.

| Component | Self-Host Setup | Cost |
| :--- | :--- | :--- |
| **Web + API Runtime** | Local Node.js (`Start-Wyckoff.bat`) or Docker (`docker compose up -d`) | Free (your own machine / VPS) |
| **Persistence** | Local JSON (`data/selfhost/state.json`) & SQLite | Free |
| **Market Data (US & Crypto)** | TradingView API (public feed or your existing TradingView subscription cookies) | Free / your existing subscription |
| **LLM Inference** | Direct Google Gemini API / Meta Muse API / OpenAI / DeepSeek / Anthropic | Pay only your own API usage |
