import { Hono } from 'hono'
import { z } from 'zod'
import {
  assertSupportedTvSymbol,
  buildLocalAttributionReport,
  evaluateSignalWithBars,
  fetchTradingViewBars,
  fetchTradingViewQuotes,
  normalizeTradingViewSymbol,
  toRecommendationRow,
  type CreateSignalInput,
  type SignalRecord,
  type TradingViewAuthConfig,
  type TradingViewBar,
} from '@wyckoff/shared'
import type { Env } from '../app'
import { authMiddleware, constantTimeEquals, type AuthContext } from '../middleware/auth'
import {
  deleteSelfHostSignal,
  isSelfHostMode,
  loadSelfHostAttributionReports,
  loadSelfHostSettings,
  loadSelfHostSignals,
  saveSelfHostAttributionReport,
  updateSelfHostSignals,
  upsertSelfHostSignal,
} from '../services/selfhost-store'

type SignalBindings = { Bindings: Env; Variables: { auth: AuthContext } }

const MAX_REPRICE_SYMBOLS = 50
const REPRICE_CONCURRENCY = 4

const MANUAL_SIGNAL_SCHEMA = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().max(80).nullable().optional(),
  signal_type: z.string().trim().max(40).nullable().optional(),
  direction: z.enum(['bullish', 'bearish']).nullable().optional(),
  signal_date: z.string().trim().max(32).nullable().optional(),
  signal_score: z.number().finite().nullable().optional(),
  initial_price: z.number().positive().finite().nullable().optional(),
  ttl_days: z.number().int().min(1).max(90).nullable().optional(),
  is_ai_recommended: z.boolean().optional(),
  phase: z.string().trim().max(120).nullable().optional(),
  action: z.string().trim().max(120).nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
})

const TV_WEBHOOK_SCHEMA = z.object({
  secret: z.string().max(1024).optional(),
  ticker: z.string().trim().max(32).optional(),
  symbol: z.string().trim().max(32).optional(),
  exchange: z.string().trim().max(24).optional(),
  name: z.string().trim().max(80).optional(),
  signal: z.string().trim().max(40).optional(),
  signal_type: z.string().trim().max(40).optional(),
  direction: z.enum(['bullish', 'bearish']).optional(),
  price: z.union([z.number(), z.string()]).optional(),
  close: z.union([z.number(), z.string()]).optional(),
  score: z.union([z.number(), z.string()]).optional(),
  confidence: z.union([z.number(), z.string()]).optional(),
  date: z.string().trim().max(40).optional(),
  time: z.string().trim().max(40).optional(),
  message: z.string().trim().max(500).optional(),
  reason: z.string().trim().max(500).optional(),
  phase: z.string().trim().max(120).optional(),
  action: z.string().trim().max(120).optional(),
  ttl_days: z.number().int().min(1).max(90).optional(),
  is_ai_recommended: z.boolean().optional(),
})

export const signalsRoutes = new Hono<SignalBindings>()

function parseFiniteNum(raw: number | string | undefined): number | null {
  if (raw == null || raw === '') return null
  const num = Number(raw)
  return Number.isFinite(num) ? num : null
}

async function resolveTvAuth(env: Env, userId = 'selfhost-local'): Promise<TradingViewAuthConfig> {
  const settings = await loadSelfHostSettings(env, userId)
  return {
    authToken: env.TRADINGVIEW_AUTH_TOKEN?.trim() || undefined,
    sessionId: String(settings.tradingview_session_id || env.TRADINGVIEW_SESSION_ID || '').trim() || undefined,
    sessionIdSign: String(settings.tradingview_session_id_sign || env.TRADINGVIEW_SESSION_ID_SIGN || '').trim() || undefined,
  }
}

async function resolveWebhookSecret(env: Env): Promise<string> {
  const settings = await loadSelfHostSettings(env, 'selfhost-local')
  return String(settings.tradingview_webhook_secret || env.TRADINGVIEW_WEBHOOK_SECRET || '').trim()
}

function buildWebhookSignalInput(body: z.infer<typeof TV_WEBHOOK_SCHEMA>): CreateSignalInput {
  const rawTicker = (body.symbol || body.ticker || '').trim()
  if (!rawTicker) throw new Error('Webhook payload missing ticker/symbol')
  const exchange = (body.exchange || '').trim().toUpperCase()
  const fullCode = rawTicker.includes(':') || !exchange ? rawTicker : `${exchange}:${rawTicker}`
  assertSupportedTvSymbol(fullCode)
  const price = parseFiniteNum(body.price) ?? parseFiniteNum(body.close)
  const score = parseFiniteNum(body.score) ?? parseFiniteNum(body.confidence)
  return {
    code: fullCode,
    name: body.name || null,
    signal_type: body.signal_type || body.signal || 'webhook',
    direction: body.direction || null,
    signal_date: body.date || body.time || null,
    source: 'webhook',
    signal_score: score,
    initial_price: price && price > 0 ? price : null,
    ttl_days: body.ttl_days || null,
    is_ai_recommended: Boolean(body.is_ai_recommended),
    phase: body.phase || null,
    action: body.action || null,
    reason: body.reason || body.message || 'TradingView Webhook alert',
  }
}

function statusCounts(signals: SignalRecord[]): Record<string, number> {
  const counts: Record<string, number> = { pending: 0, survived: 0, confirmed: 0, expired: 0 }
  for (const row of signals) counts[row.status] = (counts[row.status] || 0) + 1
  return counts
}

async function fetchBarsBySymbol(
  symbols: string[],
  auth: TradingViewAuthConfig,
): Promise<{ barsBySymbol: Map<string, TradingViewBar[]>; failed: Array<{ symbol: string; error: string }> }> {
  const barsBySymbol = new Map<string, TradingViewBar[]>()
  const failed: Array<{ symbol: string; error: string }> = []
  let idx = 0
  const workers = Array.from({ length: Math.min(REPRICE_CONCURRENCY, symbols.length) }, async () => {
    while (idx < symbols.length) {
      const symbol = symbols[idx++]!
      try {
        const bars = await fetchTradingViewBars({ symbol, interval: '1D', bars: 180, auth, timeoutMs: 12_000 })
        if (bars.length > 0) barsBySymbol.set(symbol, bars)
        else failed.push({ symbol, error: 'empty_bars' })
      } catch (err) {
        failed.push({ symbol, error: err instanceof Error ? err.message : String(err) })
      }
    }
  })
  await Promise.all(workers)
  return { barsBySymbol, failed }
}

// TradingView webhooks cannot send Bearer auth; require a configured shared secret verified in constant time.
signalsRoutes.post('/webhook/tradingview', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ error: 'Only available in self-host mode' }, 404)
  const expected = await resolveWebhookSecret(c.env)
  if (!expected) {
    return c.json({ error: 'TRADINGVIEW_WEBHOOK_SECRET is not configured' }, 503)
  }
  const raw = await c.req.json().catch(() => null)
  const parsed = TV_WEBHOOK_SCHEMA.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid TradingView webhook payload' }, 400)
  const supplied = (c.req.header('X-Webhook-Secret') || parsed.data.secret || '').trim()
  if (!supplied || !constantTimeEquals(supplied, expected)) {
    return c.json({ error: 'Unauthorized webhook secret' }, 401)
  }
  try {
    const input = buildWebhookSignalInput(parsed.data)
    const saved = await upsertSelfHostSignal(c.env, input)
    return c.json(
      { ok: true, created: saved.created, dedupe_reason: saved.dedupe_reason ?? null, signal: saved.record },
      saved.created ? 201 : 200,
    )
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return c.json({ ok: false, error: msg }, 400)
  }
})

signalsRoutes.use('*', authMiddleware)

signalsRoutes.get('/', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ error: 'Only available in self-host mode' }, 404)
  const market = c.req.query('market') || 'all'
  const status = c.req.query('status') || ''
  const limit = Math.max(1, Math.min(Number(c.req.query('limit') || 500), 2000))
  const all = await loadSelfHostSignals(c.env)
  const filtered = all
    .filter((row) => (market === 'us' || market === 'crypto' ? row.market === market : true))
    .filter((row) => (status ? row.status === status : true))
    .sort((a, b) => b.recommend_date - a.recommend_date || b.created_at.localeCompare(a.created_at))
    .slice(0, limit)
  const webhookConfigured = Boolean(await resolveWebhookSecret(c.env))
  return c.json({
    source: 'selfhost',
    webhook_configured: webhookConfigured,
    counts: statusCounts(all),
    signals: filtered,
    tracking_rows: filtered.map(toRecommendationRow),
  })
})

signalsRoutes.post('/', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ error: 'Only available in self-host mode' }, 404)
  const raw = await c.req.json().catch(() => null)
  const parsed = MANUAL_SIGNAL_SCHEMA.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid signal payload' }, 400)
  try {
    assertSupportedTvSymbol(parsed.data.code)
    let initialPrice = parsed.data.initial_price ?? null
    let name = parsed.data.name ?? null
    if (!initialPrice) {
      const tvSym = normalizeTradingViewSymbol(parsed.data.code)
      const quotes = await fetchTradingViewQuotes([tvSym]).catch(() => ({} as Record<string, { close: number | null; name: string }>))
      initialPrice = quotes[tvSym]?.close ?? null
      if (!name && quotes[tvSym]?.name) name = quotes[tvSym].name
    }
    const saved = await upsertSelfHostSignal(c.env, { ...parsed.data, name, initial_price: initialPrice, source: 'manual' })
    return c.json({ ok: true, created: saved.created, dedupe_reason: saved.dedupe_reason ?? null, signal: saved.record }, saved.created ? 201 : 200)
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
  }
})

signalsRoutes.delete('/:id', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ error: 'Only available in self-host mode' }, 404)
  const deleted = await deleteSelfHostSignal(c.env, c.req.param('id'))
  if (!deleted) return c.json({ error: 'Signal not found' }, 404)
  return c.json({ ok: true })
})

signalsRoutes.post('/reprice', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ error: 'Only available in self-host mode' }, 404)
  const signals = await loadSelfHostSignals(c.env)
  const symbols = [...new Set(signals.map((row) => row.code))].slice(0, MAX_REPRICE_SYMBOLS)
  const auth = await resolveTvAuth(c.env, c.get('auth').userId)
  const { barsBySymbol, failed } = await fetchBarsBySymbol(symbols, auth)
  const nowIso = new Date().toISOString()
  let updatedCount = 0
  const nextSignals = await updateSelfHostSignals(c.env, (current) =>
    current.map((row) => {
      const bars = barsBySymbol.get(row.code)
      if (!bars) return row
      updatedCount += 1
      return evaluateSignalWithBars(row, bars, nowIso)
    }),
  )
  const report = buildLocalAttributionReport(nextSignals)
  await saveSelfHostAttributionReport(c.env, report)
  return c.json({
    ok: true,
    repriced_symbols: symbols.length,
    updated_signals: updatedCount,
    failed,
    report,
  })
})

signalsRoutes.get('/attribution', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ error: 'Only available in self-host mode' }, 404)
  const reports = await loadSelfHostAttributionReports(c.env)
  const signals = await loadSelfHostSignals(c.env)
  const latest = reports[0] ?? buildLocalAttributionReport(signals)
  return c.json({
    source: 'selfhost',
    signal_count: signals.length,
    reports,
    latest,
  })
})

signalsRoutes.post('/attribution/rebuild', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ error: 'Only available in self-host mode' }, 404)
  const signals = await loadSelfHostSignals(c.env)
  const report = buildLocalAttributionReport(signals)
  await saveSelfHostAttributionReport(c.env, report)
  return c.json({ ok: true, report })
})
