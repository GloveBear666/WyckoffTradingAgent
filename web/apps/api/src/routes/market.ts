import { Hono } from 'hono'
import {
  assertSupportedTvSymbol,
  fetchTradingViewBars,
  fetchTradingViewFundamentals,
  fetchTradingViewOverview,
  fetchTradingViewQuotes,
  searchTradingViewSymbols,
  verifyTradingViewAuth,
  type TradingViewAuthConfig,
} from '@wyckoff/shared'
import type { Env } from '../app'
import { authMiddleware, type AuthContext } from '../middleware/auth'
import { isSelfHostMode, loadSelfHostSettings } from '../services/selfhost-store'

type MarketBindings = { Bindings: Env; Variables: { auth: AuthContext } }

export const marketRoutes = new Hono<MarketBindings>()

marketRoutes.use('*', authMiddleware)

async function resolveTvAuth(env: Env, userId?: string): Promise<TradingViewAuthConfig> {
  const settings = isSelfHostMode(env) ? await loadSelfHostSettings(env, userId || 'selfhost-local') : {}
  return {
    authToken: env.TRADINGVIEW_AUTH_TOKEN?.trim() || undefined,
    sessionId: String(settings.tradingview_session_id || env.TRADINGVIEW_SESSION_ID || '').trim() || undefined,
    sessionIdSign: String(settings.tradingview_session_id_sign || env.TRADINGVIEW_SESSION_ID_SIGN || '').trim() || undefined,
  }
}

marketRoutes.get('/search', async (c) => {
  const q = c.req.query('q') || ''
  const limit = Math.max(1, Math.min(Number(c.req.query('limit') || 10), 25))
  try {
    const items = await searchTradingViewSymbols(q, limit)
    return c.json({ items, source: 'tradingview' })
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'TradingView search failed', items: [] }, 502)
  }
})

marketRoutes.get('/overview', async (c) => {
  try {
    return c.json(await fetchTradingViewOverview())
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'TradingView overview failed' }, 502)
  }
})

marketRoutes.get('/quotes', async (c) => {
  const raw = c.req.query('symbols') || ''
  const symbols = raw.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50)
  if (symbols.length === 0) return c.json({ quotes: {}, source: 'tradingview' })
  try {
    const quotes = await fetchTradingViewQuotes(symbols)
    return c.json({ quotes, source: 'tradingview' })
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'TradingView quotes failed' }, 502)
  }
})

marketRoutes.get('/fundamentals', async (c) => {
  const symbol = c.req.query('symbol') || ''
  try {
    assertSupportedTvSymbol(symbol)
    const data = await fetchTradingViewFundamentals(symbol)
    if (!data) return c.json({ data: null, source: 'tradingview' }, 404)
    return c.json({ data, source: 'tradingview' })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'TradingView fundamentals failed'
    return c.json({ error: msg }, msg.includes('仅支持美股与加密货币') ? 400 : 502)
  }
})

marketRoutes.get('/klines', async (c) => {
  const symbol = c.req.query('symbol') || ''
  const interval = c.req.query('interval') || '1D'
  const bars = Number(c.req.query('bars') || 320)
  const adjust = c.req.query('adjust') === 'dividends' ? 'dividends' : 'splits'
  const session = c.req.query('session') === 'extended' ? 'extended' : 'regular'
  try {
    assertSupportedTvSymbol(symbol)
    const auth = await resolveTvAuth(c.env)
    const rows = await fetchTradingViewBars({ symbol, interval, bars, adjust, session, auth })
    return c.json({ symbol, interval, session, source: 'tradingview', data: rows })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'TradingView klines failed'
    return c.json({ error: msg }, msg.includes('仅支持美股与加密货币') ? 400 : 502)
  }
})

marketRoutes.post('/test', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    tradingview_session_id?: string
    tradingview_session_id_sign?: string
  }
  const saved = isSelfHostMode(c.env) ? await loadSelfHostSettings(c.env, c.get('auth').userId) : {}
  const auth: TradingViewAuthConfig = {
    sessionId: body.tradingview_session_id?.trim() || String(saved.tradingview_session_id || c.env.TRADINGVIEW_SESSION_ID || '').trim() || undefined,
    sessionIdSign: body.tradingview_session_id_sign?.trim() || String(saved.tradingview_session_id_sign || c.env.TRADINGVIEW_SESSION_ID_SIGN || '').trim() || undefined,
    authToken: c.env.TRADINGVIEW_AUTH_TOKEN?.trim() || undefined,
  }
  try {
    const authStatus = await verifyTradingViewAuth(auth)
    if (authStatus.mode !== 'public' && !authStatus.authenticated) {
      return c.json({
        ok: false,
        source: 'tradingview',
        mode: authStatus.mode,
        authenticated: false,
        token_exchange_ok: false,
        reason: authStatus.reason,
        error: `TradingView 订阅 Cookie 校验未通过：${authStatus.reason || '未能换取有效登录令牌'}`,
      }, 422)
    }
    const [quotes, bars] = await Promise.all([
      fetchTradingViewQuotes(['NASDAQ:AAPL', 'BINANCE:BTCUSDT']),
      fetchTradingViewBars({ symbol: 'NASDAQ:AAPL', interval: '1D', bars: 15, auth: { authToken: authStatus.token }, timeoutMs: 10_000 }),
    ])
    const planLabel = authStatus.plan ? `，计划=${authStatus.plan}` : ''
    const authSummary = authStatus.authenticated ? `订阅 Cookie 鉴权通过${planLabel}` : '当前为公开匿名通道'
    return c.json({
      ok: true,
      source: 'tradingview',
      mode: authStatus.mode,
      authenticated: authStatus.authenticated,
      token_exchange_ok: authStatus.authenticated,
      plan: authStatus.plan ?? null,
      sample_quotes: quotes,
      sample_bars: bars.length,
      message: `TradingView 连通性正常（${authSummary}，获取 ${bars.length} 根日 K，含美股与加密货币报价）`,
    })
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'TradingView 连通性失败' }, 502)
  }
})
