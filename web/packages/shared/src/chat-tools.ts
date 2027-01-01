import type { SupabaseClient } from '@supabase/supabase-js'
import { Output } from 'ai'
import type { generateText as GenerateTextFn } from 'ai'
import { z } from 'zod'
import {
  TV_MAX_BARS,
  detectTradingViewMarket,
  dropIncompleteCryptoBars,
  fetchTradingViewBars,
  fetchTradingViewOverview,
  fetchTradingViewQuotes,
  normalizeTradingViewSymbol,
  searchTradingViewSymbols,
} from './tradingview'
import {
  fetchValueSnapshotWithFetch,
  isCnSymbol,
  isSupportedPortfolioCode,
  normalizeCode,
  normalizePortfolioCode,
  type ValueSnapshot,
} from './agent-market'
import { buildValuePrompt, buildValueScore } from './agent-value'
import { checkPriceBasis, formatPriceBasisNote } from './price-basis'
import { deriveSignalCaptureFromAnalysis } from './signal-ledger'
import {
  attributionFormalDynamicLabel,
  attributionGovernorStatusLabel,
  attributionModeRecommendationLabel,
  attributionNextActionLabel,
  attributionOperatorSummary as buildAttributionOperatorSummary,
  attributionPromotionStatusLabel,
  checklistKeyLabel,
  checklistStatusLabel,
} from './attribution-summary'
import {
  dedupeTrackingRows,
  formatPatternReviewDigest,
  labelCandidateTerm,
  type PatternReviewRow,
} from './pattern-review'
import { ANALYSIS_CONTEXT_PACK_SCHEMA, buildStockAnalysisContextPack } from './analysis-context'
import {
  fetchEastMoneyStockNews,
  selectStockNewsHeadlines,
  type NewsEventKind,
  type NewsSentiment,
  type StockNewsHeadline,
} from './news-chart-events'
import { WYCKOFF_CHART_PLAN_SCHEMA, validateChartPlan } from './wyckoff-chart-plan'
import { normalizeMarketWatchCode, readFreshMarketWatchSnapshot, type MarketWatchQuote, type MarketWatchSnapshot } from './market-watch'
import { refreshPortfolioTotalEquity } from './portfolio-valuation'

export interface KlineRow {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface ToolDeps {
  supabase: SupabaseClient
  fetch: typeof globalThis.fetch
  generateText: typeof GenerateTextFn
  selfHost?: boolean
}

export interface LLMToolConfig {
  api_key: string
  model: string
  base_url: string
}

export type KlineDataSource = 'tradingview' | 'mixed' | 'none'

export interface KlineDataQuality {
  source: KlineDataSource
  latestTradingDate: string | null
  coverageStart: string | null
  coverageEnd: string | null
  requestedRows: number
  returnedRows: number
  isComplete: boolean
  fallbackUsed: boolean
  excludedIncompleteDate?: string | null
}

export function buildKlineDataQuality(
  source: KlineDataSource,
  requestedRows: number,
  rows: KlineRow[],
  fallbackUsed = false,
  excludedIncompleteDate: string | null = null,
): KlineDataQuality {
  const dates = rows.map((row) => row.date).filter(Boolean).sort()
  return {
    source,
    latestTradingDate: dates.at(-1) || null,
    coverageStart: dates[0] || null,
    coverageEnd: dates.at(-1) || null,
    requestedRows,
    returnedRows: rows.length,
    isComplete: rows.length >= requestedRows,
    fallbackUsed,
    ...(excludedIncompleteDate ? { excludedIncompleteDate } : {}),
  }
}

export const ANALYZE_STOCK_OUTPUT_SCHEMA = z.object({
  summary: z.string(),
  phase: z.string(),
  confidence: z.number().nullable(),
  support: z.string().nullable(),
  resistance: z.string().nullable(),
  action: z.string(),
  risk: z.string(),
  markdown: z.string(),
  data_source: z.string().nullable().optional(),
  data_asof: z.string().nullable().optional(),
  data_quality: z.object({
    source: z.enum(['tradingview', 'mixed', 'none']),
    latestTradingDate: z.string().nullable(),
    coverageStart: z.string().nullable(),
    coverageEnd: z.string().nullable(),
    requestedRows: z.number(),
    returnedRows: z.number(),
    isComplete: z.boolean(),
    fallbackUsed: z.boolean(),
    excludedIncompleteDate: z.string().nullable().optional(),
  }).nullable().optional(),
  context_pack: ANALYSIS_CONTEXT_PACK_SCHEMA.nullable().optional(),
  chart_plan: WYCKOFF_CHART_PLAN_SCHEMA.nullable().optional(),
})

export const STRATEGY_POLICY_OUTPUT_SCHEMA = z.object({
  dynamic_mode: z.string().nullable().optional(),
  dynamic_mode_label: z.string().nullable().optional(),
  execution_policy: z.string().nullable().optional(),
  execution_policy_label: z.string().nullable().optional(),
  policy_weight_active_scope: z.string().nullable().optional(),
  selection_action_count: z.number().nullable().optional(),
  selection_action_summary: z.string().nullable().optional(),
  formal_dynamic_allowed: z.boolean().nullable().optional(),
  next_action: z.string().nullable().optional(),
  next_action_label: z.string().nullable().optional(),
  signal_weights: z.record(z.number()).nullable().optional(),
  attribution_signal_weights: z.record(z.number()).nullable().optional(),
})

export const STRATEGY_DECISION_OUTPUT_SCHEMA = z.object({
  summary: z.string(),
  market_regime: z.string(),
  overall_position: z.string(),
  risk: z.string(),
  position_actions: z.array(z.object({
    code: z.string(),
    name: z.string().nullable(),
    action: z.string(),
    reason: z.string(),
    risk: z.string(),
  })),
  strategy_policy: STRATEGY_POLICY_OUTPUT_SCHEMA.nullable().optional(),
})

export type AnalyzeStockResult = z.infer<typeof ANALYZE_STOCK_OUTPUT_SCHEMA>
export type ScreenStrategyPolicy = z.infer<typeof STRATEGY_POLICY_OUTPUT_SCHEMA>
export type StrategyDecisionResult = z.infer<typeof STRATEGY_DECISION_OUTPUT_SCHEMA>

export function buildKlineDigest(data: KlineRow[]): string {
  if (data.length === 0) return '无可用K线数据'
  const last = data[data.length - 1]!
  const avg = (arr: number[]) => arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0
  const slice = (n: number) => data.slice(-n)
  const ma = (n: number) => avg(slice(n).map(d => d.close))
  const vol = (n: number) => avg(slice(n).map(d => d.volume))
  const p20 = slice(20)

  const lines = [
    `K线共${data.length}根，最新日期 ${last.date}`,
    `最新收盘 ${last.close.toFixed(2)}，开盘 ${last.open.toFixed(2)}，高 ${last.high.toFixed(2)}，低 ${last.low.toFixed(2)}`,
    `MA5=${ma(5).toFixed(2)} MA10=${ma(10).toFixed(2)} MA20=${ma(20).toFixed(2)}`,
  ]
  if (data.length >= 50) lines.push(`MA50=${ma(50).toFixed(2)}`)
  if (data.length >= 120) lines.push(`MA120=${ma(120).toFixed(2)}`)
  lines.push(
    `近20日最高 ${Math.max(...p20.map(d => d.high)).toFixed(2)}，最低 ${Math.min(...p20.map(d => d.low)).toFixed(2)}`,
    `近5日均量 ${vol(5).toFixed(0)}，近20日均量 ${vol(20).toFixed(0)}`,
    `量比(5/20) ${(vol(5) / (vol(20) || 1)).toFixed(2)}`,
  )

  const recent5 = slice(5)
  lines.push('近5日走势: ' + recent5.map(d => {
    const chg = (d.open > 0 ? ((d.close - d.open) / d.open) * 100 : 0).toFixed(1)
    return `${d.date.slice(5)} ${Number(chg) >= 0 ? '+' : ''}${chg}%`
  }).join(' → '))

  return lines.join('\n')
}

export async function fetchUserDataKeys(
  deps: ToolDeps,
  userId: string,
): Promise<{ tradingviewSessionId: string | null; tradingviewSessionSign: string | null }> {
  const { data } = await deps.supabase
    .from('user_settings')
    .select('tradingview_session_id, tradingview_session_id_sign')
    .eq('user_id', userId)
    .single()
  return {
    tradingviewSessionId: String((data as Record<string, unknown> | null)?.tradingview_session_id || '').trim() || null,
    tradingviewSessionSign: String((data as Record<string, unknown> | null)?.tradingview_session_id_sign || '').trim() || null,
  }
}

type RawMarketWatchQuote = Record<string, unknown>

export async function fetchMarketWatchSnapshot(
  _deps: ToolDeps,
  _userId: string,
  codes: string[],
  cached: unknown = null,
): Promise<MarketWatchSnapshot> {
  const requestedCodes = Array.from(new Set(codes
    .map((code) => normalizeMarketWatchCode(code))
    .filter((code) => code.length > 0 && code.length <= 24))).slice(0, 18)
  const fetchedAt = new Date().toISOString()
  if (requestedCodes.length === 0) {
    return { state: 'empty', source: 'none', requestedCodes, quotes: [], fetchedAt, fromCache: false }
  }
  const cachedSnapshot = readFreshMarketWatchSnapshot(cached, requestedCodes)
  if (cachedSnapshot) return cachedSnapshot

  try {
    const quotesMap = await fetchTradingViewQuotes(requestedCodes)
    const quotes = requestedCodes.map((requestedCode) => {
      const symbol = normalizeTradingViewSymbol(requestedCode)
      const q = quotesMap[symbol]
      return normalizeMarketWatchQuote(requestedCode, symbol, q ? {
        symbol,
        close: q.close,
        last_price: q.close,
        pct_chg: q.changePct,
        volume: q.volume,
        amount: q.amount,
      } : undefined, fetchedAt)
    })
    return {
      state: quotes.some((q) => q.price != null) ? 'ready' : 'unavailable',
      source: 'tradingview',
      requestedCodes,
      quotes,
      fetchedAt,
      fromCache: false,
    }
  } catch (err) {
    return buildUnavailableMarketWatch(requestedCodes, fetchedAt, err instanceof Error ? err.message : 'TradingView quotes failed')
  }
}

function buildUnavailableMarketWatch(requestedCodes: string[], fetchedAt: string, message: string): MarketWatchSnapshot {
  return { state: 'unavailable', source: 'none', requestedCodes, quotes: [], fetchedAt, fromCache: false, message }
}

function normalizeMarketWatchQuote(
  requestedCode: string,
  symbol: string,
  row: RawMarketWatchQuote | undefined,
  fallbackAsOf: string,
): MarketWatchQuote {
  const price = numberFrom(row, ['last', 'price', 'current', 'close'])
  const previousClose = numberFrom(row, ['pre_close', 'previous_close', 'prev_close'])
  const directChange = numberFrom(row, ['pct_chg', 'change_pct', 'percent_change', 'changePercent'])
  const changePct = directChange ?? (price != null && previousClose ? ((price - previousClose) / previousClose) * 100 : null)
  return {
    requestedCode,
    symbol,
    price,
    changePct,
    previousClose,
    volume: numberFrom(row, ['volume', 'vol']),
    asOf: normalizeMarketWatchTimestamp(row?.timestamp || row?.time || row?.datetime || row?.date, fallbackAsOf),
  }
}

function normalizeMarketWatchTimestamp(value: unknown, fallback: string): string {
  if (value == null || value === '') return fallback
  const numeric = Number(value)
  if (Number.isFinite(numeric) && numeric > 0) {
    const milliseconds = numeric < 10_000_000_000 ? numeric * 1000 : numeric
    const date = new Date(milliseconds)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  const date = new Date(String(value))
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString()
}

function numberFrom(row: RawMarketWatchQuote | undefined, keys: string[]): number | null {
  if (!row) return null
  for (const key of keys) {
    const value = Number(row[key])
    if (Number.isFinite(value)) return value
  }
  return null
}

export async function fetchKlineForAgentWithQuality(
  _deps: ToolDeps,
  code: string,
  keys: { tradingviewSessionId?: string | null; tradingviewSessionSign?: string | null } = {},
  _userId = '',
): Promise<{ rows: KlineRow[]; quality: KlineDataQuality }> {
  if (isCnSymbol(code)) {
    return { rows: [], quality: buildKlineDataQuality('none', 320, []) }
  }
  try {
    const auth = keys.tradingviewSessionId
      ? { sessionId: keys.tradingviewSessionId || undefined, sessionIdSign: keys.tradingviewSessionSign || undefined }
      : undefined
    const requestedBars = 320
    const fetchBars = detectTradingViewMarket(code) === 'crypto' ? Math.min(requestedBars + 1, TV_MAX_BARS) : requestedBars
    const bars = await fetchTradingViewBars({ symbol: code, interval: '1D', bars: fetchBars, auth })
    const mapped: KlineRow[] = bars.map((b) => ({
      date: b.date,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }))
    const completed = dropIncompleteCryptoBars(code, mapped, '1D')
    const rows = completed.bars.slice(-requestedBars)
    const excludedDate = completed.excludedDates.at(-1) ?? null
    if (rows.length) return { rows, quality: buildKlineDataQuality('tradingview', requestedBars, rows, false, excludedDate) }
  } catch { /* fallthrough */ }
  return { rows: [], quality: buildKlineDataQuality('none', 320, []) }
}

export async function fetchKlineForAgent(
  deps: ToolDeps,
  code: string,
  keys: { tradingviewSessionId?: string | null; tradingviewSessionSign?: string | null } = {},
  userId = '',
): Promise<KlineRow[]> {
  return (await fetchKlineForAgentWithQuality(deps, code, keys, userId)).rows
}

export async function fetchValueSnapshotForAgent(
  deps: ToolDeps,
  code: string,
  keys: { tradingviewSessionId?: string | null } = {},
): Promise<ValueSnapshot> {
  return fetchValueSnapshotWithFetch(deps.fetch, code, keys)
}

export function buildValueAgentDigest(snapshot: ValueSnapshot): string {
  const base = buildValuePrompt(snapshot)
  const score = buildValueScore(snapshot.metrics)
  if (!snapshot.metrics) return base
  const strengths = score.strengths.map((item) => item.label).join('；') || '暂无明显质量加分项'
  const risks = score.risks.map((item) => item.label).join('；') || '暂无明显价值面风险项'
  const lines = [
    base,
    `价值面评级：${score.label}`,
    `质量信号：${strengths}`,
    `风险信号：${risks}`,
    ...formatTradingViewContextLines(snapshot.metrics),
  ]
  if (score.severe) lines.push('严重风险：多项核心指标同时恶化或高杠杆叠加亏损，建议仅作观察/规避，不作为加仓依据。')
  return lines.join('\n')
}

function formatTradingViewContextLines(m: NonNullable<ValueSnapshot['metrics']>): string[] {
  const out: string[] = []
  const fmtPct = (v: number | undefined) => (v != null ? `${v >= 0 ? '+' : ''}${v.toFixed(2)}%` : '')
  if (m.earnings_release_next_date || m.earnings_release_date) {
    const eps = m.eps_forecast_next_fq != null ? `（下季预期 EPS ${m.eps_forecast_next_fq.toFixed(2)}）` : ''
    out.push(`财报日历：上次 ${m.earnings_release_date || '--'} | 下次 ${m.earnings_release_next_date || '--'}${eps}`)
  }
  const extParts: string[] = []
  if (m.premarket_close != null) extParts.push(`盘前 ${m.premarket_close.toFixed(2)} (${fmtPct(m.premarket_change)})`)
  if (m.postmarket_close != null) extParts.push(`盘后 ${m.postmarket_close.toFixed(2)} (${fmtPct(m.postmarket_change)})`)
  if (extParts.length > 0) out.push(`扩展时段：${extParts.join(' | ')}`)
  const flowParts: string[] = []
  if (m.relative_volume_intraday != null) flowParts.push(`盘中量比 ${m.relative_volume_intraday.toFixed(2)}x`)
  if (m.relative_volume_10d != null) flowParts.push(`10日量比 ${m.relative_volume_10d.toFixed(2)}x`)
  if (m.vwap != null) flowParts.push(`VWAP ${m.vwap.toFixed(2)}`)
  if (m.rsi != null) flowParts.push(`RSI ${m.rsi.toFixed(1)}`)
  if (m.adx != null) flowParts.push(`ADX ${m.adx.toFixed(1)}`)
  if (m.atr != null) flowParts.push(`ATR ${m.atr.toFixed(2)}`)
  if (flowParts.length > 0) out.push(`量能与波动：${flowParts.join(' | ')}`)
  const consensusParts: string[] = []
  if (m.recommendation_mark != null) consensusParts.push(`分析师评分 ${m.recommendation_mark.toFixed(2)}（1强买-5强卖）`)
  if (m.price_target_median != null) consensusParts.push(`中位目标价 $${m.price_target_median.toFixed(2)}`)
  if (m.debt_to_equity != null) consensusParts.push(`Debt/Equity ${m.debt_to_equity.toFixed(2)}`)
  if (m.free_cash_flow_margin_ttm != null) consensusParts.push(`FCF Margin ${m.free_cash_flow_margin_ttm.toFixed(2)}%`)
  if (consensusParts.length > 0) out.push(`估值与共识校准：${consensusParts.join(' | ')}`)
  return out
}

export async function fetchQuotes(
  deps: ToolDeps,
  stocks: { code: string | number }[],
): Promise<Record<string, Record<string, number>>> {
  if (stocks.length === 0) return {}
  try {
    const codes = stocks.map((r) => normalizePortfolioCode(r.code) || normalizeCode(r.code)).filter(Boolean)
    const quotesMap = await fetchTradingViewQuotes(codes, deps.fetch)
    const result: Record<string, Record<string, number>> = {}
    for (const [sym, q] of Object.entries(quotesMap)) {
      const row: Record<string, number> = {
        close: q.close ?? 0,
        last_price: q.close ?? 0,
        pct_chg: q.changePct ?? 0,
        volume: q.volume ?? 0,
      }
      result[sym] = row
      const portfolioCode = normalizePortfolioCode(sym)
      if (portfolioCode) result[portfolioCode] = row
    }
    return result
  } catch {
    return {}
  }
}

export async function execSearchStock(_deps: ToolDeps, _userId: string, query: string): Promise<string> {
  const q = query.trim()
  if (!q) return '请输入美股或加密货币名称/代码（如 AAPL、NVDA、BTCUSDT）'
  try {
    const items = await searchTradingViewSymbols(q, 10)
    if (items.length === 0) return `未找到匹配 "${q}" 的美股或加密货币标的`
    const quotes = await fetchTradingViewQuotes(items.map((i) => i.symbol)).catch(() => ({} as Record<string, { close: number | null; changePct: number | null }>))
    return items.map((item) => {
      const qt = quotes[item.symbol]
      const priceStr = qt?.close != null ? ` | $${qt.close.toFixed(qt.close >= 10 ? 2 : 4)}` : ''
      const pctStr = qt?.changePct != null ? ` (${qt.changePct >= 0 ? '+' : ''}${qt.changePct.toFixed(2)}%)` : ''
      return `${item.symbol} ${item.name} [${item.market.toUpperCase()}]${priceStr}${pctStr}`
    }).join('\n')
  } catch (err) {
    return `TradingView 搜索失败：${err instanceof Error ? err.message : String(err)}`
  }
}

export async function execViewPortfolio(deps: ToolDeps, userId: string): Promise<string> {
  const portfolioId = `USER_LIVE:${userId}`

  const [pfResult, posResult] = await Promise.all([
    deps.supabase.from('portfolios').select('free_cash').eq('portfolio_id', portfolioId).single(),
    deps.supabase.from('portfolio_positions').select('code, name, shares, cost_price, buy_dt, stop_loss').eq('portfolio_id', portfolioId),
  ])

  const cash = pfResult.data?.free_cash || 0
  const positions = posResult.data || []

  if (positions.length === 0) {
    return `当前无持仓。可用资金：$${cash.toLocaleString()}`
  }

  const lines = positions.map((p) => {
    const sl = p.stop_loss ? ` | 止损 $${p.stop_loss.toFixed(2)}` : ''
    return `${p.code} ${p.name || ''} | 数量 ${p.shares} | 成本 $${p.cost_price.toFixed(2)} | 建仓 ${p.buy_dt || '未知'}${sl}`
  })
  const totalCost = positions.reduce((s, p) => s + p.shares * p.cost_price, 0)

  return [
    `持仓 ${positions.length} 项，可用资金 $${cash.toLocaleString()}，持仓成本合计 $${totalCost.toLocaleString()}`,
    '',
    ...lines,
  ].join('\n')
}

function formatOverviewQuoteLine(b: { name: string; symbol: string; close: number | null; changePct: number | null }): string {
  const price = b.close != null ? b.close.toFixed(b.close >= 1000 ? 1 : (b.close >= 10 ? 2 : 3)) : '--'
  const pct = b.changePct != null ? `${b.changePct >= 0 ? '+' : ''}${b.changePct.toFixed(2)}%` : '--'
  return `- ${b.name} (${b.symbol}): ${price} (${pct})`
}

export async function execMarketOverview(_deps: ToolDeps): Promise<string> {
  try {
    const overview = await fetchTradingViewOverview()
    if (!overview.benchmarks.length) return '暂无最新美股/加密货币市场快照'
    const lines = [
      '数据来源：TradingView（美股、宏观流动性与加密货币结构）',
      `数据日期：${overview.tradeDate} (UTC)`,
      '',
      '### 核心基准',
      ...overview.benchmarks.map(formatOverviewQuoteLine),
    ]
    if (overview.macro.length > 0) {
      lines.push('', '### 宽度、利率与跨资产宏观', ...overview.macro.map(formatOverviewQuoteLine))
    }
    if (overview.cryptoStructure.length > 0) {
      lines.push('', '### 加密货币结构与轮动', ...overview.cryptoStructure.map(formatOverviewQuoteLine))
    }
    const derivedParts: string[] = []
    if (overview.derived.yield_spread_10y_2y_bps != null) derivedParts.push(`10Y-2Y利差 ${overview.derived.yield_spread_10y_2y_bps} bps`)
    if (overview.derived.hyg_lqd_ratio != null) derivedParts.push(`HYG/LQD信用比 ${overview.derived.hyg_lqd_ratio}`)
    if (overview.derived.btc_perp_basis_pct != null) derivedParts.push(`BTC永续基差 ${overview.derived.btc_perp_basis_pct >= 0 ? '+' : ''}${overview.derived.btc_perp_basis_pct}%`)
    if (derivedParts.length > 0) lines.push('', `派生指标：${derivedParts.join(' | ')}`)
    return lines.join('\n')
  } catch (err) {
    return `无法获取美股/加密货币大盘快照：${err instanceof Error ? err.message : String(err)}`
  }
}

type MarketIndexKey = 'spy' | 'qqq' | 'iwm' | 'vix' | 'btc' | 'eth'

const MARKET_INDEXES: Record<MarketIndexKey, { code: string; name: string }> = {
  spy: { code: 'AMEX:SPY', name: 'S&P 500 (SPY)' },
  qqq: { code: 'NASDAQ:QQQ', name: 'Nasdaq 100 (QQQ)' },
  iwm: { code: 'AMEX:IWM', name: 'Russell 2000 (IWM)' },
  vix: { code: 'TVC:VIX', name: 'CBOE VIX' },
  btc: { code: 'BINANCE:BTCUSDT', name: 'Bitcoin (BTC/USDT)' },
  eth: { code: 'BINANCE:ETHUSDT', name: 'Ethereum (ETH/USDT)' },
}

export async function execMarketHistory(
  deps: ToolDeps,
  userId: string,
  model: unknown,
  days = 100,
  index: MarketIndexKey = 'spy',
): Promise<string> {
  const requestedDays = Math.min(Math.max(Math.trunc(days) || 100, 1), 250)
  const fetchDays = Math.max(requestedDays, 20)
  const target = MARKET_INDEXES[index] || MARKET_INDEXES.spy
  const keys = await fetchUserDataKeys(deps, userId).catch(() => ({ tradingviewSessionId: null, tradingviewSessionSign: null }))
  const auth = keys.tradingviewSessionId
    ? { sessionId: keys.tradingviewSessionId, sessionIdSign: keys.tradingviewSessionSign || undefined }
    : undefined
  const bars = await fetchTradingViewBars({ symbol: target.code, interval: '1D', bars: fetchDays, auth })
  const rows: KlineRow[] = bars.map((b) => ({
    date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume,
  }))
  if (rows.length === 0) return `无法获取 ${target.name} 过去 ${requestedDays} 根日线 K 线。`
  const digest = buildMarketHistoryDigest(target.name, rows.slice(-requestedDays))
  const result = await deps.generateText({
    model: model as Parameters<typeof GenerateTextFn>[0]['model'],
    system: '你是威科夫美股与加密货币量价分析师。基于历史OHLCV，判断阶段、供需关系、量价背离与关键支撑压力。不得编造数据。',
    prompt: digest,
  })
  return result.text || digest
}

function buildMarketHistoryDigest(name: string, rows: KlineRow[]): string {
  const last = rows[rows.length - 1]!
  const first = rows[0]!
  const avg = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / Math.max(values.length, 1)
  const latest20 = rows.slice(-20)
  const high = Math.max(...rows.map((r) => r.high))
  const low = Math.min(...rows.map((r) => r.low))
  const ret = first.close > 0 ? (last.close / first.close - 1) * 100 : 0
  const vol5 = avg(rows.slice(-5).map((r) => r.volume))
  const vol20 = avg(latest20.map((r) => r.volume))
  const closePos = high > low ? ((last.close - low) / (high - low)) * 100 : 0
  const recent = rows.slice(-30).map((r) => [
    r.date, r.open.toFixed(2), r.high.toFixed(2), r.low.toFixed(2), r.close.toFixed(2), Math.round(r.volume),
  ].join(','))
  return [
    `指数：${name}`,
    '数据来源：TradingView 日线K线',
    `样本：最近${rows.length}个交易日，${first.date} 至 ${last.date}`,
    `区间涨跌：${ret >= 0 ? '+' : ''}${ret.toFixed(2)}%，区间高点 ${high.toFixed(2)}，低点 ${low.toFixed(2)}，当前区间位置 ${closePos.toFixed(1)}%`,
    `近5日均量 ${vol5.toFixed(0)}，近20日均量 ${vol20.toFixed(0)}，量比(5/20) ${(vol5 / (vol20 || 1)).toFixed(2)}`,
    '',
    '请结合以下最近30根K线判断量价关系和威科夫阶段：',
    '```csv',
    'date,open,high,low,close,volume',
    ...recent,
    '```',
  ].join('\n')
}

/**
 * 拉个股近期消息,供 Step 1.5 核证结构判断。
 *
 * 为什么不用 web_search:那个是 provider 侧工具,只在 DeepSeek Responses 通道
 * 挂得上(见 chat-language-model 的 providerTools)。走 chat 通道时它整个不存在,
 * 核证一步就断了。这个走东财接口,两条通道都在。
 *
 * 定位是核证,不是选股依据 —— 先有量价结构结论,再看消息能不能对上。所以输出
 * 里明写这一句,不让模型倒过来用。
 */
export async function execStockNews(deps: ToolDeps, code: string, name: string | null, limit: number): Promise<string> {
  const normalized = normalizeCode(code)
  if (!isCnSymbol(normalized)) {
    return `${code} 不是 A 股 6 位代码。个股消息检索目前只覆盖 A 股（数据源为东方财富），港股/美股请用其它工具或公开信息。`
  }
  const rows = await fetchEastMoneyStockNews(normalized, deps.fetch).catch(() => null)
  if (rows === null) return `消息源暂时不可用，未能取到 ${normalized} ${name || ''} 的消息。不要据此断定「没有消息」。`
  const headlines = selectStockNewsHeadlines(rows, Math.min(Math.max(limit, 1), 20), normalized, name || '')
  if (headlines.length === 0) {
    return `未检索到 ${normalized} ${name || ''} 的相关消息（已过滤涨停板、龙虎榜、盘后集锦这类无事件内核的标题）。这说明检索没有命中，不等于确实无事发生。`
  }
  return [
    `${normalized} ${name || ''} 近期消息 ${headlines.length} 条（来源：东方财富，按发布日倒序）`,
    '用途：核证量价结构判断。先有结构结论，再看消息能否对上；不要反过来用消息推结构。',
    '注意：发布日是自然日，未贴到交易日；周末与盘后消息通常反映在下一交易日。',
    '',
    ...headlines.map(formatNewsHeadlineLine),
  ].join('\n')
}

function formatNewsHeadlineLine(row: StockNewsHeadline): string {
  const tags = [row.kind ? NEWS_KIND_LABEL[row.kind] : '未归类', NEWS_SENTIMENT_LABEL[row.sentiment]].join('/')
  return [`- ${row.date} [${tags}] ${row.title}`, row.summary ? `  摘要：${row.summary}` : ''].filter(Boolean).join('\n')
}

const NEWS_KIND_LABEL: Record<NewsEventKind, string> = {
  regulatory: '监管',
  risk: '风险',
  earnings: '业绩',
  holder: '股东',
  deal: '交易',
}

const NEWS_SENTIMENT_LABEL: Record<NewsSentiment, string> = {
  bullish: '偏多',
  bearish: '偏空',
  mixed: '多空混杂',
  unknown: '中性',
}

export async function execQueryRecommendations(deps: ToolDeps, limit: number): Promise<string> {
  const [recommendations, signals] = await Promise.all([
    fetchRecommendationReviewRows(deps, limit),
    fetchSignalPendingReviewRows(deps, limit),
  ])
  const data = dedupeTrackingRows(recommendations.concat(signals))
    .sort((a, b) => reviewDateNumber(b.recommend_date) - reviewDateNumber(a.recommend_date))
    .slice(0, Math.max(limit, 0))
  if (data.length === 0 && deps.selfHost) {
    return '暂无本地信号复盘记录。可通过 TradingView Webhook（POST /api/signals/webhook/tradingview）、读盘室 analyze_stock 或 /tracking 页录入信号并刷新收益。'
  }
  return formatPatternReviewDigest(data)
}

async function fetchRecommendationReviewRows(deps: ToolDeps, limit: number): Promise<PatternReviewRow[]> {
  const { data } = await deps.supabase
    .from('recommendation_tracking')
    .select(
      'code, name, recommend_date, recommend_count, initial_price, current_price, change_pct, is_ai_recommended, funnel_score, candidate_lane, entry_type, signal_key, candidate_status, mainline_score',
    )
    .order('recommend_date', { ascending: false })
    .limit(limit)
  return (data ?? []).map((row) => ({ ...row, source_type: 'recommendation_tracking' }))
}

async function fetchSignalPendingReviewRows(deps: ToolDeps, limit: number): Promise<PatternReviewRow[]> {
  const { data } = await deps.supabase
    .from('signal_pending')
    .select(
      'code,name,signal_type,signal_date,status,signal_score,snap_close,candidate_lane,entry_type,signal_key,candidate_status,mainline_score',
    )
    .in('status', ['pending', 'survived', 'confirmed'])
    .order('signal_date', { ascending: false })
    .limit(limit)
  return (data ?? []).map(mapSignalPendingReviewRow).filter((row): row is PatternReviewRow => row !== null)
}

function mapSignalPendingReviewRow(row: Record<string, unknown>): PatternReviewRow | null {
  const recommendDate = signalDateNumber(row.signal_date)
  if (!recommendDate) return null
  const signalType = stringOrNull(row.signal_type)
  const status = stringOrNull(row.status) || 'pending'
    return {
      code: normalizeCode(row.code as string | number),
      name: stringOrNull(row.name) || normalizeCode(row.code as string | number),
    recommend_date: recommendDate,
    recommend_count: 1,
    initial_price: numberOrNull(row.snap_close),
    current_price: null,
    change_pct: null,
    is_ai_recommended: false,
    candidate_lane: stringOrNull(row.candidate_lane) || signalType,
    entry_type: stringOrNull(row.entry_type),
    signal_key: stringOrNull(row.signal_key) || signalType,
    candidate_status: stringOrNull(row.candidate_status) || status,
    mainline_score: numberOrNull(row.mainline_score),
    source_type: 'signal_pending',
    signal_status: status,
    signal_type: signalType,
  }
}

function signalDateNumber(value: unknown): number {
  const digits = String(value || '').replaceAll('-', '')
  return /^\d{8}$/.test(digits) ? Number(digits) : 0
}

function reviewDateNumber(value: string | number): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  return signalDateNumber(value)
}

function stringOrNull(value: unknown): string | null {
  const text = String(value ?? '').trim()
  return text ? text : null
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function jsonMapOrNull(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== 'string' || value.trim() === '') return null
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

export async function execQueryAttribution(deps: ToolDeps, limit: number): Promise<string> {
  const baseQuery = deps.supabase
    .from('strategy_attribution_reports')
    .select('report_date,market,window_start,window_end,shadow_diff_stats_json,recommendations_json')
  const scopedQuery = deps.selfHost ? baseQuery : baseQuery.eq('market', 'cn')
  const { data } = await scopedQuery
    .order('report_date', { ascending: false })
    .limit(Math.max(Math.trunc(limit) || 1, 1))

  if (!data || data.length === 0) {
    if (deps.selfHost) {
      return '暂无本地策略归因报告。请先通过 TradingView Webhook、analyze_stock 或 /tracking 页累积信号样本，再在 /attribution 或 /tracking 页点击「刷新收益并重算归因」。'
    }
    return '暂无策略归因报告；Web 只读取远端 strategy_attribution_reports，本地 --no-write 报告请用 CLI/MCP 的 query_history(source="attribution") 查看。'
  }
  const latestDate = String(data[0]!.report_date || '')
  const freshness = dataFreshnessNote(latestDate, '策略归因')
  const body = data.map(formatAttributionReport).join('\n\n---\n\n')
  return freshness ? `${freshness}\n\n${body}` : body
}

function formatAttributionReport(row: Record<string, unknown>): string {
  const shadow = jsonMapOrNull(row.shadow_diff_stats_json) || {}
  const governor = jsonMapOrNull(shadow.policy_governor) || {}
  const execution = withAttributionActiveScope(
    jsonMapOrNull(shadow.policy_execution_state) || attributionExecutionFallback(governor, row.recommendations_json),
  )
  const operations = jsonMapOrNull(shadow.policy_operations_brief) || {}
  const latest = jsonMapOrNull(shadow.latest) || {}
  const actions = jsonArray(row.recommendations_json).filter(isSignalAction).slice(0, 8)
  const sourceLine = row.market === 'us_crypto'
    ? '数据来源：本地自托管 strategy_attribution_reports（TradingView 收益回填，未扣滑点/手续费）'
    : '数据来源：远端 strategy_attribution_reports（Web 不读取本地 --no-write 报告）'
  return [
    `策略归因报告 ${String(row.report_date || '-')}`,
    sourceLine,
    `窗口：${String(row.window_start || '-')} 至 ${String(row.window_end || '-')}`,
    attributionGovernorLine(governor),
    `下一步：${String(governor.next_action_summary || '-')}`,
    `治理摘要：${String(governor.summary || '-')}`,
    promotionChecklistLine(governor.promotion_checklist),
    attributionExecutionLine(execution),
    `操作摘要：${buildAttributionOperatorSummary({ operations, execution, latest, actions })}`,
    latestShadowLine(latest),
    sampleLine('Shadow 新增样本', latest.diff_added_sample),
    sampleLine('Shadow 移除样本', latest.diff_removed_sample),
    actionLines(actions),
  ].filter(Boolean).join('\n')
}

function attributionExecutionFallback(governor: Record<string, unknown>, rawActions: unknown): Record<string, unknown> {
  const horizon = String(governor.horizon || '5')
  const actionCount = jsonArray(rawActions).filter(row => isSignalAction(row) && String(row.horizon || payloadOf(row).horizon || '') === horizon).length
  const formal = fallbackFormalDynamic(governor)
  const formalBlockReason = formal.allowed ? 'execution_state=missing' : formal.reason
  return withAttributionActiveScope({
    funnel_dynamic_policy: 'unknown',
    horizon,
    scope: actionCount > 0 ? 'funnel_shadow' : 'none',
    signal_action_count: actionCount,
    promotion_status: String(governor.promotion_status || 'unknown'),
    next_action: String(governor.next_action || 'keep_shadow_observe'),
    next_action_summary: String(governor.next_action_summary || '-'),
    formal_dynamic_allowed: false,
    formal_dynamic_block_reason: formalBlockReason,
    promotion_checklist: Array.isArray(governor.promotion_checklist) ? governor.promotion_checklist : [],
    summary: actionCount > 0 ? `h=${horizon} 有 ${actionCount} 个信号级调权；缺少后端执行态，默认只按 shadow 展示。` : '暂无可执行信号调权。',
  })
}

function attributionExecutionLine(execution: Record<string, unknown>): string {
  return [
    `执行态：${executionModeText(execution.funnel_dynamic_policy)}`,
    `周期=h${String(execution.horizon || '5')}`,
    `作用范围=${executionScopeText(execution)}`,
    `晋级=${attributionPromotionStatusLabel(execution.promotion_status)}`,
    `下一步=${attributionNextActionLabel(execution.next_action)}`,
    `正式dynamic=${formalDynamicText(execution)}`,
    `可执行调权=${Number(execution.signal_action_count || 0)}`,
    String(execution.summary || ''),
  ].filter(Boolean).join(' | ')
}

function executionModeText(raw: unknown): string {
  const value = String(raw || 'unknown').trim()
  const labels: Record<string, string> = {
    on: '正式调权(on)',
    shadow: 'shadow 对照(shadow)',
    off: '静态策略(off)',
    unknown: '未知模式',
  }
  return labels[value] || `${value} 模式`
}

function executionScopeText(execution: Record<string, unknown>): string {
  const active = String(execution.active_scope || '无')
  const scope = String(execution.scope || 'none').trim()
  return scope && scope !== 'none' ? `${active}（底层=${scope}）` : active
}

function attributionGovernorLine(governor: Record<string, unknown>): string {
  return [
    `策略治理：状态=${attributionGovernorStatusLabel(governor.status)}`,
    `建议=${attributionModeRecommendationLabel(governor.mode_recommendation)}`,
    `下一步=${attributionNextActionLabel(governor.next_action)}`,
    `晋级=${attributionPromotionStatusLabel(governor.promotion_status)}`,
    `自动生效=${Boolean(governor.auto_apply) ? '是' : '否'}`,
  ].join(' ')
}

function withAttributionActiveScope(execution: Record<string, unknown>): Record<string, unknown> {
  const flags = attributionActiveFlags(execution)
  return {
    ...execution,
    active_scope: String(execution.active_scope || flags.active_scope),
    funnel_shadow_weights_active: execution.funnel_shadow_weights_active ?? flags.funnel_shadow_weights_active,
    funnel_formal_weights_active: execution.funnel_formal_weights_active ?? flags.funnel_formal_weights_active,
  }
}

function attributionActiveFlags(execution: Record<string, unknown>): Record<string, unknown> {
  const actionCount = Number(execution.signal_action_count || 0)
  const scope = String(execution.scope || 'none').trim()
  const shadowActive = actionCount > 0 && scope === 'funnel_shadow'
  const formalActive = actionCount > 0 && scope === 'funnel_formal'
  const labels = []
  if (formalActive) labels.push('正式漏斗')
  else if (shadowActive) labels.push('漏斗shadow')
  return {
    active_scope: labels.join('+') || '无',
    funnel_shadow_weights_active: shadowActive,
    funnel_formal_weights_active: formalActive,
  }
}

function formalDynamicText(execution: Record<string, unknown>): string {
  return attributionFormalDynamicLabel(execution)
}

function fallbackFormalDynamic(governor: Record<string, unknown>): { allowed: boolean, reason: string } {
  const explicit = truthValue(governor.formal_dynamic_allowed)
  if (explicit === true) {
    const checklistBlock = promotionChecklistBlockReason(governor.promotion_checklist)
    return checklistBlock ? { allowed: false, reason: checklistBlock } : { allowed: true, reason: '' }
  }
  if (explicit === false) {
    return { allowed: false, reason: String(governor.formal_dynamic_block_reason || 'formal_dynamic_allowed=false') }
  }
  if (String(governor.next_action || '').trim() === 'manual_review_dynamic_on') {
    return { allowed: false, reason: 'manual_review_required' }
  }
  if (String(governor.next_action || '').trim() === 'formal_dynamic_approved') {
    const checklistBlock = promotionChecklistBlockReason(governor.promotion_checklist)
    return checklistBlock ? { allowed: false, reason: checklistBlock } : { allowed: true, reason: '' }
  }
  if (String(governor.next_action || '').trim() === 'review_policy_actions') {
    return { allowed: false, reason: promotionChecklistBlockReason(governor.promotion_checklist) || 'signal_actions_review_required' }
  }
  if (String(governor.next_action || '').trim() === 'run_backtest_confirmation') {
    return { allowed: false, reason: 'backtest_confirmation_required' }
  }
  if (String(governor.next_action || '').trim() === 'keep_shadow_backtest_failed') {
    return { allowed: false, reason: 'backtest_confirmation_failed' }
  }
  return { allowed: false, reason: String(governor.next_action || 'unknown') }
}

function promotionChecklistBlockReason(raw: unknown): string {
  const rows = arrayValues(raw).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
  if (rows.length === 0) return 'promotion_checklist=missing'
  const blocked = rows
    .map((row) => {
      const status = String(row.status || '').trim().toLowerCase()
      return ['pass', 'not_required'].includes(status) ? '' : `${String(row.key || 'unknown')}:${status || 'unknown'}`
    })
    .filter(Boolean)
  return blocked.length ? `promotion_checklist=${blocked.join(',')}` : ''
}

function truthValue(value: unknown): boolean | null {
  if (value === true || value === false) return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true') return true
    if (normalized === 'false') return false
  }
  return null
}

function promotionChecklistLine(raw: unknown): string {
  const rows = arrayValues(raw).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
  if (rows.length === 0) return '晋级检查：暂无'
  return `晋级检查：${rows.map((row) => `${checklistKeyLabel(row.key)}:${checklistStatusLabel(row.status)}`).join('；')}`
}

function latestShadowLine(latest: Record<string, unknown>): string {
  const selection = jsonMapOrNull(latest.selection_summary) || {}
  if (!latest.trade_date && Object.keys(selection).length === 0) return '最新 Shadow：暂无'
  return [
    `最新 Shadow：${String(latest.trade_date || '-')} / ${String(latest.regime || '-')}`,
    `base=${fmtUnknown(selection.base_count)}`,
    `shadow=${fmtUnknown(selection.shadow_count)}`,
    `新增=${fmtUnknown(selection.diff_added_count)}`,
    `移除=${fmtUnknown(selection.diff_removed_count)}`,
    `Jaccard=${fmtUnknown(selection.jaccard)}`,
  ].join(' | ')
}

function sampleLine(label: string, raw: unknown): string {
  const sample = arrayValues(raw).map(String).filter(Boolean).slice(0, 12)
  return `${label}：${sample.length > 0 ? sample.join(', ') : '-'}`
}

function actionLines(actions: Record<string, unknown>[]): string {
  if (actions.length === 0) return '调权明细：无'
  const lines = actions.map(actionLine)
  return `调权明细：\n${lines.join('\n')}`
}

function actionLine(row: Record<string, unknown>): string {
  const payload = payloadOf(row)
  const scope = jsonMapOrNull(payload.scope) || {}
  const target = String(row.target || payload.target || '-')
  const label = scopedSignalLabel(target, scope)
  const evidence = jsonMapOrNull(payload.evidence) || {}
  return [
    `- ${label}`,
    String(row.type || payload.action || '-'),
    `h=${String(row.horizon || payload.horizon || '-')}`,
    `x${fmtWeight(payload.weight_multiplier)}`,
    `avg=${fmtUnknown(evidence.avg_return_pct)}`,
    `win=${fmtUnknown(evidence.win_rate_pct)}%`,
    `dd=${fmtUnknown(evidence.avg_drawdown_pct)}`,
  ].join(' | ')
}

function scopedSignalLabel(signal: string, scope: Record<string, unknown>): string {
  const parts = [
    scope.regime ? `regime=${String(scope.regime)}` : '',
    scope.lane ? `lane=${String(scope.lane)}` : '',
    scope.entry_type || scope.entry ? `entry=${String(scope.entry_type || scope.entry)}` : '',
  ].filter(Boolean)
  return parts.length > 0 ? `${signal}[${parts.join(', ')}]` : signal
}

function jsonArray(raw: unknown): Record<string, unknown>[] {
  const value = typeof raw === 'string' ? parseJson(raw) : raw
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item)) : []
}

function arrayValues(raw: unknown): unknown[] {
  const value = typeof raw === 'string' ? parseJson(raw) : raw
  return Array.isArray(value) ? value : []
}

function isSignalAction(row: Record<string, unknown>): boolean {
  const action = String(row.type || payloadOf(row).action || '')
  return action !== '' && action !== 'policy_governor'
}

function payloadOf(row: Record<string, unknown>): Record<string, unknown> {
  return jsonMapOrNull(row.reason) || {}
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

function fmtWeight(raw: unknown): string {
  const value = Number(raw ?? 1)
  return Number.isFinite(value) ? value.toFixed(2) : '1.00'
}

function fmtUnknown(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw.toFixed(2).replace(/\.00$/, '')
  const text = String(raw ?? '').trim()
  return text || '-'
}

export async function execExecutePortfolioUpdate(
  deps: ToolDeps,
  userId: string,
  action: 'add' | 'update' | 'delete',
  code: string,
  name: string | null,
  shares: number | null,
  cost_price: number | null,
  stop_loss: number | null,
  buy_dt: string | null = null,
): Promise<string> {
  const portfolioId = `USER_LIVE:${userId}`
  const normalized = normalizePortfolioCode(code)
  if (!normalized || !isSupportedPortfolioCode(normalized)) {
    return '执行失败：无效标的代码（仅支持美股 AAPL / NVDA 或加密货币 BTCUSDT / ETHUSDT）'
  }

  if (action === 'delete') {
    const { error } = await deps.supabase
      .from('portfolio_positions')
      .delete()
      .eq('portfolio_id', portfolioId)
      .eq('code', normalized)
    if (error) return `删除失败: ${error.message}`
    const valuation = await refreshPortfolioTotalEquity(deps, userId)
    return `✅ 已删除 ${normalized} ${name || ''}；${valuation.message}`
  }

  if (action === 'add' || action === 'update') {
    if (!name || !shares || !cost_price) {
      return '执行失败：缺少 name、shares、cost_price 参数'
    }
    const buyDate = (buy_dt || '').trim()
    if (action === 'add') {
      if (!buyDate) return '执行失败：缺少建仓日 buy_dt，请询问用户后再写入'
      if (!isValidBuyDt(buyDate)) return '执行失败：buy_dt 必须是合法日期 YYYYMMDD 或 YYYY-MM-DD'
    } else if (buyDate && !isValidBuyDt(buyDate)) {
      return '执行失败：buy_dt 必须是合法日期 YYYYMMDD 或 YYYY-MM-DD'
    }
    const record = buildPortfolioWriteRecord(portfolioId, normalized, action, name, shares, cost_price, stop_loss, buyDate)
    const error = await savePortfolioPosition(deps, portfolioId, normalized, action, record)
    const currency = normalized.endsWith('.HK') ? 'HK$' : '$'
    if (error) return `执行失败: ${error}`
    const valuation = await refreshPortfolioTotalEquity(deps, userId)
    return `✅ 已${action === 'add' ? '新增' : '更新'} ${normalized} ${name} ${shares}股 @${currency}${cost_price}${stop_loss ? ` 止损${currency}${stop_loss}` : ''}；${valuation.message}`
  }

  return '未知操作'
}

export function buildPortfolioWriteRecord(
  portfolioId: string,
  code: string,
  _action: 'add' | 'update',
  name: string,
  shares: number,
  cost_price: number,
  stop_loss: number | null,
  buy_dt = '',
): Record<string, unknown> {
  // update 默认不写 buy_dt：Step4 sellable_shares 用它做 A 股 T+1，写成「今天」会把可卖仓冻住。
  // stop_loss 仅在显式给到有限数字时写入；工具 schema 是 nullable，LLM 省略时传来 null，
  // 若仍写入会把已有止损清掉，Step4 止损强平/继承都会失效。
  const record: Record<string, unknown> = {
    portfolio_id: portfolioId,
    code,
    name,
    shares,
    cost_price,
  }
  if (buy_dt) record.buy_dt = buy_dt
  if (typeof stop_loss === 'number' && Number.isFinite(stop_loss)) record.stop_loss = stop_loss
  return record
}

export function isValidBuyDt(raw: string): boolean {
  const text = raw.trim()
  const iso = /^\d{8}$/.test(text)
    ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}`
    : text
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

async function savePortfolioPosition(
  deps: ToolDeps,
  portfolioId: string,
  code: string,
  action: 'add' | 'update',
  record: Record<string, unknown>,
): Promise<string | null> {
  if (action === 'add') {
    const { error } = await deps.supabase.from('portfolio_positions').insert(record)
    if (error?.message && /duplicate|unique/i.test(error.message)) {
      return '持仓已存在，无法 add；请改用 update'
    }
    return error?.message || null
  }
  const { data, error } = await deps.supabase
    .from('portfolio_positions')
    .update(record)
    .eq('portfolio_id', portfolioId)
    .eq('code', code)
    .select('id')
  if (error) return error.message
  if (Array.isArray(data) && data.length > 0) return null
  return '持仓不存在，无法 update；请改用 add 并提供建仓日 buy_dt'
}

export interface ScreenStockItem {
  code: string
  name: string
  funnel_score: number | null
  change_pct: number | null
  candidate_lane: string | null
  candidate_label: string | null
  entry_type: string | null
}

export interface ScreenResult {
  date: string
  stocks: ScreenStockItem[]
  meta: { ai_count: number }
  strategy_policy?: ScreenStrategyPolicy | null
}

export const SCREEN_RESULT_OUTPUT_SCHEMA = z.object({
  date: z.string(),
  stocks: z.array(z.object({
    code: z.string(),
    name: z.string(),
    funnel_score: z.number().nullable(),
    change_pct: z.number().nullable(),
    candidate_lane: z.string().nullable(),
    candidate_label: z.string().nullable(),
    entry_type: z.string().nullable(),
  })),
  meta: z.object({ ai_count: z.number() }),
  strategy_policy: STRATEGY_POLICY_OUTPUT_SCHEMA.nullable().optional(),
})

export async function execScreenStocks(deps: ToolDeps): Promise<ScreenResult> {
  const { data } = await deps.supabase
    .from('recommendation_tracking')
    .select('code, name, recommend_date, funnel_score, change_pct, is_ai_recommended, candidate_lane, entry_type')
    .eq('is_ai_recommended', true)
    .order('recommend_date', { ascending: false })
    .limit(30)

  if (!data || data.length === 0) return { date: '', stocks: [], meta: { ai_count: 0 } }

  const latestDate = data[0]!.recommend_date
  const latest = data.filter(r => r.recommend_date === latestDate)
  const strategyPolicy = await fetchLatestStrategyPolicy(deps)

  const result: ScreenResult = {
    date: latestDate,
    stocks: latest.map(r => ({
      code: normalizeCode(r.code),
      name: r.name,
      funnel_score: r.funnel_score ?? null,
      change_pct: r.change_pct ?? null,
      candidate_lane: r.candidate_lane ?? null,
      candidate_label: labelCandidateTerm(r.candidate_lane ?? r.entry_type ?? ''),
      entry_type: r.entry_type ?? null,
    })),
    meta: { ai_count: latest.length },
  }
  if (strategyPolicy) result.strategy_policy = strategyPolicy

  return result
}

async function fetchLatestStrategyPolicy(deps: ToolDeps): Promise<ScreenStrategyPolicy | null> {
  try {
    const { data } = await deps.supabase
      .from('signal_policy_shadow_runs')
      .select('trade_date,market,shadow_diff_stats_json,recommendations_json')
      .eq('market', 'cn')
      .order('trade_date', { ascending: false })
      .limit(1)
    return strategyPolicyFromRow(Array.isArray(data) ? data[0] : null)
  } catch {
    return null
  }
}

function strategyPolicyFromRow(row: unknown): ScreenStrategyPolicy | null {
  const item = recordValue(row)
  const shadow = recordValue(item?.shadow_diff_stats_json)
  const operations = recordValue(shadow?.policy_operations_brief)
  const execution = recordValue(shadow?.policy_execution_state)
  const governor = recordValue(shadow?.policy_governor)
  const summary = stringValue(operations?.selection_action_summary)
  const weights = policyWeightsFromRows(Array.isArray(item?.recommendations_json) ? item.recommendations_json : [], stringValue(governor?.horizon))
  if (!summary && Object.keys(weights).length === 0 && !stringValue(operations?.active_scope)) return null
  return {
    dynamic_mode: stringValue(execution?.funnel_dynamic_policy) || null,
    execution_policy: stringValue(execution?.funnel_dynamic_policy) || null,
    policy_weight_active_scope: stringValue(operations?.active_scope || execution?.active_scope) || null,
    selection_action_count: numberValue(operations?.selection_action_count),
    selection_action_summary: summary || null,
    formal_dynamic_allowed: booleanValue(operations?.formal_dynamic_allowed ?? execution?.formal_dynamic_allowed),
    next_action: stringValue(operations?.next_action || execution?.next_action || governor?.next_action) || null,
    signal_weights: Object.keys(weights).length ? weights : null,
    attribution_signal_weights: Object.keys(weights).length ? weights : null,
  }
}

function policyWeightsFromRows(rows: unknown[], horizon: string): Record<string, number> {
  const weights: Record<string, number> = {}
  for (const row of rows) {
    const item = recordValue(row)
    if (!item || (horizon && stringValue(item.horizon) !== horizon)) continue
    const payload = jsonRecord(item.reason)
    const target = stringValue(payload?.target ?? item.target)
    const multiplier = numberValue(payload?.weight_multiplier ?? item.weight_multiplier)
    if (target && multiplier != null) weights[target] = multiplier
  }
  return weights
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    return recordValue(JSON.parse(value))
  } catch {
    return null
  }
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function booleanValue(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/** 取实时最新价用于核对复权口径（TradingView）。取不到返回 null，不猜。 */
async function fetchLivePrice(deps: ToolDeps, code: string): Promise<number | null> {
  const quotes = await fetchQuotes(deps, [{ code }])
    .catch((): Record<string, Record<string, number>> => ({}))
  const tvSym = normalizeTradingViewSymbol(code)
  const normalized = normalizePortfolioCode(code) || normalizeCode(code)
  const row = quotes[tvSym] || quotes[normalized]
  if (!row) return null
  const price = row.last_price || row.close || row.last || row.price || row.current || 0
  return Number.isFinite(price) && price > 0 ? price : null
}

export async function execAnalyzeStock(
  deps: ToolDeps, userId: string, _config: LLMToolConfig, model: unknown, code: string, name: string | null,
): Promise<AnalyzeStockResult> {
  const keys = await fetchUserDataKeys(deps, userId)
  if (isCnSymbol(code)) {
    return buildAnalyzeError(code, name, `当前系统仅支持美股与加密货币，不支持中国 A 股标的：${code}`)
  }
  const [klineResult, valueSnapshot] = await Promise.all([
    fetchKlineForAgentWithQuality(deps, code, keys, userId),
    fetchValueSnapshotForAgent(deps, code, keys).catch((): ValueSnapshot => ({ symbol: code, source: 'none', metrics: null, reason: 'not-found' })),
  ])
  const { rows: kline, quality } = klineResult
  if (kline.length === 0) {
    return buildAnalyzeError(code, name, `无法从 TradingView 获取 ${code} ${name || ''} 的K线数据，请检查美股/加密货币代码格式（如 AAPL / NVDA / BTCUSDT / ETHUSDT）或订阅状态。`)
  }

  const basisNote = formatPriceBasisNote(checkPriceBasis(
    kline[kline.length - 1]?.close ?? null,
    await fetchLivePrice(deps, code),
  ))
  const digest = [
    `数据来源：${quality.source === 'tradingview' ? 'TradingView' : quality.source}`,
    `数据覆盖：${quality.coverageStart || '未知'} 至 ${quality.coverageEnd || '未知'}；最新交易日：${quality.latestTradingDate || '未知'}；返回 ${quality.returnedRows}/${quality.requestedRows} 根${quality.excludedIncompleteDate ? `；已排除未完成K线 ${quality.excludedIncompleteDate}（UTC 未收盘）` : ''}${quality.fallbackUsed ? '；已发生数据源回退' : ''}`,
    buildKlineDigest(kline),
    basisNote,
  ].join('\n')
  const valueDigest = buildValueAgentDigest(valueSnapshot)
  const contextPack = buildStockAnalysisContextPack({ symbol: code, name, kline, dataQuality: quality, valueSnapshot })
  const systemPrompt = `你是威科夫分析大师。基于以下K线数据和价值面摘要，对 ${code} ${name || ''} 进行深度诊断。主框架仍是量价与威科夫阶段判断，价值面只作为质量、风险和仓位置信度校准：技术面负责时机，价值面负责是否值得提高/降低结论置信度。
1. 当前威科夫阶段（积累/上涨/派发/下跌），Phase A-E 定位
2. 量价关系分析（供需力量对比，近期量比变化）
3. 均线形态（多头/空头排列，金叉/死叉）
4. 关键支撑与阻力位
5. 价值面校准（盈利质量、成长、杠杆、现金流如何影响置信度）
6. 主力行为判断（是否有吸筹/出货迹象）
7. 操作建议与风险提示（含建议止损位）

按结构化 schema 输出。markdown 字段保留一段简洁专业的 Markdown 诊断正文。

chart_plan 字段用于前端作图，填写规则：
- phases：威科夫阶段划分。判断不出来的阶段就不要填，五个阶段不必凑齐；宁可少标一段，不要硬套。structure 用 accumulation/distribution/markup/markdown，日期用 YYYY-MM-DD 且必须落在上面给出的数据覆盖区间内。
- events：关键事件，date 必须是数据里真实存在的交易日。term 填威科夫术语原文（SC/AR/ST/Spring/SOS/LPS/UTAD/BC 等），reason 用中文一句话说明判为该术语的理由。
- forecast：未来 30 个交易日的推演，targetPrice 是 horizon 末端目标价，与 K 线同为前复权口径。看不出方向就填 sideways，判断不了就整个填 null。
- 不要输出价格带或逐日预测数值，这两项由程序从 K 线算出。`
  const userPrompt = `${valueDigest}\n\n${digest}`
  try {
    const result = await deps.generateText({
      model: model as Parameters<typeof GenerateTextFn>[0]['model'],
      system: systemPrompt,
      prompt: userPrompt,
      output: Output.object({ schema: ANALYZE_STOCK_OUTPUT_SCHEMA }),
    })
    const finalResult = withAnalyzeQuality(normalizeAnalyzeOutput(result.output, result.text), quality, contextPack, kline)
    await persistLocalAnalysisObservation(deps, code, name, finalResult, kline).catch(() => undefined)
    return finalResult
  } catch {
    const fallback = await deps.generateText({
      model: model as Parameters<typeof GenerateTextFn>[0]['model'],
      system: systemPrompt + '\n\n请用纯 JSON 输出，字段: summary, phase, confidence, support, resistance, action, risk, markdown。',
      prompt: userPrompt,
    })
    const finalResult = withAnalyzeQuality(parseAnalyzeFallback(fallback.text, code, name), quality, contextPack, kline)
    await persistLocalAnalysisObservation(deps, code, name, finalResult, kline).catch(() => undefined)
    return finalResult
  }
}

async function persistLocalAnalysisObservation(
  deps: ToolDeps,
  code: string,
  name: string | null,
  result: AnalyzeStockResult,
  kline: KlineRow[],
): Promise<void> {
  if (!deps.selfHost || result.data_source === 'none' || kline.length === 0) return
  const latest = kline[kline.length - 1]
  const capture = deriveSignalCaptureFromAnalysis({
    code,
    name,
    phase: result.phase,
    confidence: result.confidence,
    support: result.support,
    resistance: result.resistance,
    action: result.action,
    summary: result.summary,
    latestDate: result.data_asof ?? latest?.date ?? null,
    latestClose: latest?.close ?? null,
    events: result.chart_plan?.events ?? null,
  })
  if (!capture) return
  await deps.supabase.from('signal_pending').insert({
    code: capture.code,
    name: capture.name,
    signal_type: capture.signal_type,
    signal_date: capture.signal_date,
    source: capture.source,
    signal_score: capture.signal_score,
    snap_close: capture.initial_price,
    is_ai_recommended: capture.is_ai_recommended,
    phase: capture.phase,
    action: capture.action,
    support: capture.support,
    resistance: capture.resistance,
    reason: capture.reason,
  })
}

function buildAnalyzeError(code: string, name: string | null, message: string): AnalyzeStockResult {
  return {
    summary: message,
    phase: '数据不足',
    confidence: null,
    support: null,
    resistance: null,
    action: '暂不判断',
    risk: '数据源不可用，不能据此交易。',
    markdown: `## ${code} ${name || ''}\n${message}`,
    data_source: 'none',
    data_asof: null,
    data_quality: buildKlineDataQuality('none', 320, []),
  }
}

function withAnalyzeQuality(
  result: AnalyzeStockResult,
  quality: KlineDataQuality,
  contextPack?: AnalyzeStockResult['context_pack'],
  kline?: KlineRow[],
): AnalyzeStockResult {
  return {
    ...result,
    data_source: quality.source,
    data_asof: quality.latestTradingDate,
    data_quality: quality,
    context_pack: contextPack,
    // 模型给的日期会编。落在 K 线之外的阶段和事件在这里就丢掉,不要带到前端去画。
    chart_plan: result.chart_plan && kline?.length ? validateChartPlan(result.chart_plan, kline) : null,
  }
}

function normalizeAnalyzeOutput(output: AnalyzeStockResult | undefined, text: string): AnalyzeStockResult {
  if (output) return output
  return parseAnalyzeFallback(text, '', null)
}

function parseAnalyzeFallback(text: string, code: string, name: string | null): AnalyzeStockResult {
  const raw = text || ''
  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0])
      return {
        summary: String(parsed.summary || parsed.markdown || raw).slice(0, 2000),
        phase: String(parsed.phase || '未知'),
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : null,
        support: parsed.support != null ? String(parsed.support) : null,
        resistance: parsed.resistance != null ? String(parsed.resistance) : null,
        action: String(parsed.action || '详见正文'),
        risk: String(parsed.risk || '请结合实时行情与自身风险承受能力。'),
        markdown: String(parsed.markdown || parsed.summary || raw),
      }
    } catch { /* fall through */ }
  }
  const label = [code, name].filter(Boolean).join(' ')
  return {
    summary: raw || '分析完成但无结构化输出',
    phase: '未结构化',
    confidence: null,
    support: null,
    resistance: null,
    action: '详见正文',
    risk: '请结合实时行情与自身风险承受能力。',
    markdown: label ? `## ${label}\n${raw}` : raw || '分析完成但无输出',
  }
}

export async function execGenerateAiReport(
  deps: ToolDeps, userId: string, _config: LLMToolConfig, model: unknown, codes: string[],
): Promise<string> {
  const [keys, strategyPolicy] = await Promise.all([
    fetchUserDataKeys(deps, userId),
    fetchLatestStrategyPolicy(deps),
  ])
  const policyDigest = formatStrategyPolicyDigest(strategyPolicy)

  const results: string[] = []
  for (const code of codes.slice(0, 3)) {
    const [klineResult, valueSnapshot] = await Promise.all([
      fetchKlineForAgentWithQuality(deps, code, keys, userId),
      fetchValueSnapshotForAgent(deps, code, keys).catch((): ValueSnapshot => ({ symbol: code, source: 'none', metrics: null, reason: 'not-found' })),
    ])
    const { rows: kline, quality } = klineResult
    if (kline.length === 0) {
      results.push(`## ${code}\n无法获取K线数据。美股/加密货币请使用 TradingView 标准代码（如 NASDAQ:AAPL、NVDA、BINANCE:BTCUSDT、ETH-USD）。\n`)
      continue
    }
    const excludedNote = quality.excludedIncompleteDate
      ? `已排除未完成K线 ${quality.excludedIncompleteDate}（UTC 未收盘），以下仅基于已收盘K线。\n`
      : ''
    const digest = `${excludedNote}${buildKlineDigest(kline)}`
    const valueDigest = buildValueAgentDigest(valueSnapshot)
    const result = await deps.generateText({
      model: model as Parameters<typeof GenerateTextFn>[0]['model'],
      system: `你是威科夫分析大师。为 ${code} 撰写一份简明研报，包含：阶段判断、量价特征、价值面校准、关键价位、操作建议、当前策略治理影响。价值面只校准质量/风险/置信度，不替代技术面。250字以内。`,
      prompt: `策略治理:\n${policyDigest}\n\n${valueDigest}\n\n${digest}`,
    })
    results.push(`## ${code}\n${result.text || '无输出'}\n`)
  }

  const report = results.join('\n---\n\n')
  return strategyPolicy ? `### 策略治理\n${policyDigest}\n\n---\n\n${report}` : report
}

export async function execStrategyDecision(deps: ToolDeps, userId: string, model: unknown): Promise<StrategyDecisionResult> {
  const portfolioId = `USER_LIVE:${userId}`

  const [posResult, signalResult, strategyPolicy] = await Promise.all([
    deps.supabase.from('portfolio_positions').select('code, name, shares, cost_price, stop_loss').eq('portfolio_id', portfolioId),
    deps.supabase.from('market_signal_daily').select('*').order('trade_date', { ascending: false }).limit(1).single(),
    fetchLatestStrategyPolicy(deps),
  ])

  const positions = posResult.data || []
  const signal = signalResult.data

  if (positions.length === 0) {
    return {
      summary: '当前无持仓，无法给出操作建议。建议先通过选股工具寻找标的。',
      market_regime: signal?.benchmark_regime || '未知',
      overall_position: '空仓',
      risk: '没有持仓数据，不能生成个股级调仓建议。',
      position_actions: [],
      strategy_policy: strategyPolicy,
    }
  }

  const posInfo = positions.map(p =>
    `${p.code} ${p.name} | ${p.shares}股/枚 成本$${p.cost_price}${p.stop_loss ? ` 止损$${p.stop_loss}` : ''}`
  ).join('\n')

  const marketInfo = signal
    ? `大盘状态: ${signal.benchmark_regime || '未知'}, 上证: ${signal.main_index_close || '--'}, A50涨幅: ${signal.a50_pct_chg || '--'}%, VIX: ${signal.vix_close || '--'}`
    : await execMarketOverview(deps)
  const policyInfo = formatStrategyPolicyDigest(strategyPolicy)
  const sysPrompt = '你是威科夫大师。基于用户的持仓和当前市场环境，为每只持仓股给出操作建议（买入加仓/持有/减仓/卖出），并给出整体仓位管理建议。按结构化 schema 输出，必须附带风险提示。'
  const userPrompt = `当前持仓:\n${posInfo}\n\n市场环境:\n${marketInfo}\n\n策略治理:\n${policyInfo}`
  const defaultRegime = signal?.benchmark_regime || '未知'
  try {
    const result = await deps.generateText({
      model: model as Parameters<typeof GenerateTextFn>[0]['model'],
      system: sysPrompt,
      prompt: userPrompt,
      output: Output.object({ schema: STRATEGY_DECISION_OUTPUT_SCHEMA }),
    })
    return withStrategyPolicy(result.output || strategyDecisionFallback(result.text, defaultRegime), strategyPolicy)
  } catch {
    const fallback = await deps.generateText({
      model: model as Parameters<typeof GenerateTextFn>[0]['model'],
      system: sysPrompt + '\n\n请用纯 JSON 输出，字段: summary, market_regime, overall_position, risk, position_actions。',
      prompt: userPrompt,
    })
    return withStrategyPolicy(strategyDecisionFallback(fallback.text, defaultRegime), strategyPolicy)
  }
}

function strategyDecisionFallback(text: string, regime: string): StrategyDecisionResult {
  const raw = text || ''
  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0])
      return {
        summary: String(parsed.summary || raw),
        market_regime: String(parsed.market_regime || regime),
        overall_position: String(parsed.overall_position || '详见摘要'),
        risk: String(parsed.risk || '请结合实时行情与自身风险承受能力。'),
        position_actions: Array.isArray(parsed.position_actions) ? parsed.position_actions : [],
      }
    } catch { /* fall through */ }
  }
  return {
    summary: raw || '无法生成建议',
    market_regime: regime,
    overall_position: '详见摘要',
    risk: '请结合实时行情与自身风险承受能力。',
    position_actions: [],
  }
}

function withStrategyPolicy(result: StrategyDecisionResult, policy: ScreenStrategyPolicy | null): StrategyDecisionResult {
  return policy ? { ...result, strategy_policy: policy } : result
}

function formatStrategyPolicyDigest(policy: ScreenStrategyPolicy | null): string {
  if (!policy) return '无最新策略治理摘要。'
  const lines = [
    `执行策略: ${executionModeText(policy.execution_policy || policy.dynamic_mode || 'unknown')}`,
    `生效范围: ${policy.policy_weight_active_scope || '未知'}`,
    `下一步: ${attributionNextActionLabel(policy.next_action)}`,
    `候选源治理: ${policy.selection_action_summary || '无'}`,
  ]
  const weights = policy.attribution_signal_weights || policy.signal_weights
  if (weights && Object.keys(weights).length > 0) {
    lines.push(`归因调权: ${Object.entries(weights).map(([key, value]) => `${key}×${value.toFixed(2)}`).join('，')}`)
  }
  return lines.join('\n')
}

export async function execIntradayAnalysis(deps: ToolDeps, userId: string, code: string): Promise<string> {
  if (isCnSymbol(code)) return `当前系统仅支持美股与加密货币，不支持标的：${code}`
  const keys = await fetchUserDataKeys(deps, userId).catch(() => ({ tradingviewSessionId: null, tradingviewSessionSign: null }))
  const auth = keys.tradingviewSessionId
    ? { sessionId: keys.tradingviewSessionId, sessionIdSign: keys.tradingviewSessionSign || undefined }
    : undefined
  const periods = ['1m', '5m', '15m'] as const
  const results = await Promise.all(periods.map(async (period) => {
    try {
      const bars = await fetchTradingViewBars({ symbol: code, interval: period, bars: period === '1m' ? 300 : 100, auth })
      return bars.map((b): KlineRow => ({
        date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume,
      }))
    } catch {
      return []
    }
  }))
  const [rows1m, rows5m, rows15m] = results
  if (!rows1m || rows1m.length < 10) return `${code} 无法从 TradingView 获取分钟线数据，请检查代码或订阅权限。`
  const profile = computeIntradayProfile(rows1m, rows5m || [], rows15m || [])
  const lines = [
    `📊 ${code} 盘中简评（${rows1m.length}根1m线，仅供参考，权威评分以后端策略为准）`,
    `VWAP位置: ${profile.vwapPos > 0 ? '上方' : '下方'} ${profile.vwapPos.toFixed(2)}%`,
    `日内位置: ${(profile.closePos * 100).toFixed(0)}%（0=最低 100=最高）`,
    `5m趋势: ${profile.trendShort} | 15m趋势: ${profile.trendMid}`,
    `30m动量: ${profile.momentum30m.toFixed(2)}% | 15m动量: ${profile.momentum15m.toFixed(2)}%`,
    `量能分布: ${profile.volumeConcentration}`,
    `参考强度: ${profile.strengthScore.toFixed(0)}/100（简化算法，不含量价深度分析）`,
  ]
  return lines.join('\n')
}

interface IntradayProfileWeb {
  vwapPos: number; closePos: number
  trendShort: string; trendMid: string
  momentum30m: number; momentum15m: number
  volumeConcentration: string; strengthScore: number
}

function computeIntradayProfile(rows1m: KlineRow[], rows5m: KlineRow[], rows15m: KlineRow[]): IntradayProfileWeb {
  const closes1m = rows1m.map(r => r.close)
  const volumes1m = rows1m.map(r => r.volume)
  const highs1m = rows1m.map(r => r.high || r.close)
  const lows1m = rows1m.map(r => r.low || r.close)
  const last = closes1m[closes1m.length - 1]!
  const dayHigh = Math.max(...highs1m)
  const dayLow = Math.min(...lows1m)
  const dayRange = Math.max(dayHigh - dayLow, 1e-8)
  const closePos = Math.max(0, Math.min(1, (last - dayLow) / dayRange))
  const totalAmount = rows1m.reduce((s, r) => s + r.close * r.volume, 0)
  const totalVol = volumes1m.reduce((s, v) => s + v, 0)
  const vwap = totalVol > 0 ? totalAmount / totalVol : last
  const vwapPos = vwap > 0 ? (last / vwap - 1) * 100 : 0
  const momentum30m = retPct(closes1m, 30)
  const momentum15m = retPct(closes1m, 15)
  const trendShort = rows5m.length >= 4 ? computeTrendDir(rows5m) : computeTrendDir(rows1m)
  const trendMid = rows15m.length >= 4 ? computeTrendDir(rows15m) : 'flat'
  const mid = (dayHigh + dayLow) / 2
  const volAbove = rows1m.filter(r => r.close >= mid).reduce((s, r) => s + r.volume, 0)
  const volTotal = totalVol || 1
  const ratio = volAbove / volTotal
  const volumeConcentration = ratio > 0.62 ? '堆量在高位' : ratio < 0.38 ? '堆量在低位' : '均匀分布'
  const strengthScore = computeStrength(vwapPos, closePos, momentum30m, momentum15m, trendShort, trendMid, volumeConcentration)
  return { vwapPos, closePos, trendShort, trendMid, momentum30m, momentum15m, volumeConcentration, strengthScore }
}

function retPct(closes: number[], lookback: number): number {
  if (closes.length <= lookback) return 0
  const base = closes[closes.length - 1 - lookback]!
  const now = closes[closes.length - 1]!
  return base > 0 ? (now / base - 1) * 100 : 0
}

function computeTrendDir(rows: KlineRow[]): string {
  if (rows.length < 4) return 'flat'
  const closes = rows.slice(-8).map(r => r.close)
  const n = closes.length
  const xMean = (n - 1) / 2
  const yMean = closes.reduce((a, b) => a + b, 0) / n
  let num = 0, den = 0
  for (let i = 0; i < n; i++) { num += (i - xMean) * (closes[i]! - yMean); den += (i - xMean) ** 2 }
  const slope = den > 0 ? num / den : 0
  const pctSlope = (slope / (yMean || 1)) * 100
  if (pctSlope > 0.03) return 'up'
  if (pctSlope < -0.03) return 'down'
  return 'flat'
}

function computeStrength(vwap: number, closePos: number, m30: number, m15: number, ts: string, tm: string, vc: string): number {
  let s = 50
  s += vwap >= 0.8 ? 12 : vwap >= 0 ? 5 : -8
  s += closePos >= 0.8 ? 10 : closePos >= 0.6 ? 4 : closePos < 0.35 ? -10 : 0
  s += m30 >= 0.8 ? 8 : m30 >= 0.3 ? 3 : m30 <= -0.8 ? -8 : 0
  s += m15 <= -0.5 ? -5 : m15 >= 0.4 ? 3 : 0
  s += vc === '堆量在高位' ? 5 : vc === '堆量在低位' ? -5 : 0
  s += ts === 'up' ? 4 : ts === 'down' ? -4 : 0
  s += tm === 'up' ? 3 : tm === 'down' ? -3 : 0
  return Math.max(0, Math.min(100, s))
}

function todayDateString(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
}

const FRESHNESS_FALLBACK: Record<string, string> = {
  尾盘记录: '建议改用 screen_stocks 获取最新候选池，对候选标的调用 intraday_analysis 获取实时盘中数据做尾盘判断。',
  市场信号: '建议调用 market_history 获取实时大盘K线做判断。',
  策略归因: '建议直接调用 query_attribution 读取远端报告，或用 screen_stocks 查看候选池。',
}

function dataFreshnessNote(dataDate: string, label: string): string {
  const today = todayDateString()
  const dStr = String(dataDate || '').replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3').slice(0, 10)
  if (!dStr || dStr >= today) return ''
  const diffMs = new Date(today).getTime() - new Date(dStr).getTime()
  const diffDays = Math.round(diffMs / 86_400_000)
  if (diffDays <= 3) return ''
  const fallback = FRESHNESS_FALLBACK[label] || ''
  return `⚠️ ${label}最新数据日期为 ${dStr}，距今已 ${diffDays} 天，数据可能已过期。${fallback}`.trim()
}
