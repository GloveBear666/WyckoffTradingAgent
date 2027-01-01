<div align="center">

# Wyckoff Trading Agent — Self-Host Edition

**美股 & 加密货币威科夫量价分析自托管系统 · TradingView 数据源 · Google Gemini & Meta Muse**

[![Python](https://img.shields.io/badge/python-3.11+-blue.svg)](https://www.python.org/)
[![Node](https://img.shields.io/badge/node-20+-green.svg)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-AGPL--3.0-green.svg)](LICENSE)

[English](docs/README_EN.md) | [自托管指南](SELFHOST.md) | [架构文档](docs/ARCHITECTURE.md)

</div>

---

纯自托管版本，已移除所有商业会员墙、返佣引流链接、第三方埋点与云端 SaaS 强依赖：

- **覆盖市场**：仅支持 **美股、美股 ETF 与加密货币**（`NASDAQ:AAPL`、`NVDA`、`AMEX:SPY`、`NASDAQ:QQQ`、`BINANCE:BTCUSDT`、`ETH-USD`、`SOLUSDT` 等），已排除中国 A 股与港股。
- **行情数据源**：统一接入 **TradingView API**（支持免登录公开行情，也支持填入你的 TradingView 订阅 Cookie 获取更高权限数据）。
- **大模型支持**：原生优先适配 **Google Gemini**（Gemini 2.5 / Gemini 3.x + thought-signature 完整回放）与 **Meta Muse**（`api.meta.ai/v1`：`muse-spark-1.3` / `muse-wonder-1.0` / `muse-ember-1.1`），同时兼容 OpenAI、DeepSeek、Anthropic 及自定义自建网关。
- **零云端依赖**：单机 Node.js 自托管服务 + 本地 JSON 持久化（`data/selfhost/state.json`），无需 Supabase、Cloudflare 或 Vercel。

> 风险提示：本项目仅用于量化研究、教学与技术分析辅助，不构成任何投资建议或收益承诺。

---

## 一键部署（Docker）

```bash
git clone https://github.com/GloveBear666/WyckoffTradingAgent.git
cd WyckoffTradingAgent
cp .env.selfhost.example .env
# 在 .env 中填入 GEMINI_API_KEY / MUSE_API_KEY 与可选 TradingView 订阅 Cookie
docker compose up -d --build
```

启动后访问 `http://127.0.0.1:8787`。如暴露至公网，请在 `.env` 中设置强随机 `SELFHOST_AUTH_TOKEN` 与 `ALLOWED_ORIGINS`，并置于 Caddy / Nginx HTTPS 反向代理之后。

---

## Windows 本地一键启动

- 双击仓库根目录的 **`Start-Wyckoff.bat`**（或桌面快捷方式 **`Wyckoff Self-Host`**）。
- 首次启动会自动从 `.env.selfhost.example` 生成 `.env`、安装并构建前端与后端，然后自动打开 `http://127.0.0.1:8787`。
- 修改源码后再次双击会自动增量重编；运行 `Start-Wyckoff.bat -Dev` 可启动 Vite 热更新开发模式（`http://localhost:5173`）。
- 生成/重建桌面快捷方式：
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts/start-windows.ps1 -CreateShortcut
  ```

---

## 核心功能

- **读盘室（AI Chat）**：串联 TradingView 实时报价、K 线、基本面、持仓检查与威科夫结构诊断。
- **单股 / 加密货币分析**：320 日线 K 线图、均线、支撑阻力、威科夫结构标记、基本面快照与 AI 研报。
- **斐波那契画线**：支持美股与加密货币标的的自动区间低高点与回调/扩展位绘制。
- **多标的对抗**：并发拉取多只美股或加密货币日线，以 `AMEX:SPY` 为基准对比相对强弱、回撤与量能。
- **持仓诊断**：本地保存持仓与现金，通过 TradingView 实时报价刷新 USD 权益并生成风控建议。
- **数据导出**：支持单标与批量（最多 6 个）导出原始 / 增强 OHLCV CSV 与 ZIP。
- **CLI 与 MCP Server**：支持终端交互（`wyckoff`）、本地面板（`wyckoff dashboard`）及 MCP 工具接入。

---

## 环境变量说明（`.env` 或网页 `/settings`）

| 变量 | 说明 |
| :--- | :--- |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Google Gemini API Key 与默认模型（如 `gemini-2.5-flash` / `gemini-3.1-pro-preview`） |
| `MUSE_API_KEY`, `MUSE_MODEL` | Meta Muse API Key 与模型（`muse-spark-1.3` / `muse-wonder-1.0` / `muse-ember-1.1`） |
| `TRADINGVIEW_SESSION_ID`, `TRADINGVIEW_SESSION_ID_SIGN` | 可选：TradingView 订阅 Cookie（浏览器 DevTools → Application → Cookies → `tradingview.com`） |
| `TRADINGVIEW_WEBHOOK_SECRET` | 可选：启用 `POST /api/signals/webhook/tradingview` 接收 TradingView 告警写入本地信号账本所需的共享密钥 |
| `SELFHOST_AUTH_TOKEN` | 建议在公网暴露时设置（32+ 位随机字符） |
| `ALLOWED_ORIGINS` | 反向代理公网域名白名单（逗号分隔） |

详细配置与部署步骤见 [SELFHOST.md](SELFHOST.md)。

## License

[AGPL-3.0](LICENSE)
