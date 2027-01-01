/**
 * Pure local signal ledger, TradingView bar outcome evaluation, and strategy attribution engine.
 * Designed for self-host US Equities & Crypto tracking without requiring Supabase.
 */

import { detectMarket, isSupportedKlineCode, normalizeCode } from './agent-market'
import { normalizeTradingViewSymbol, type TradingViewBar } from './tradingview'

export type SignalStatus = 'pending' | 'survived' | 'confirmed' | 'expired'
export type SignalSource = 'webhook' | 'analyze_stock' | 'manual'
export type SignalDirection = 'bullish' | 'bearish'

export const SIGNAL_HORIZONS = [1, 3, 5, 10, 20] as const
export const DEFAULT_SIGNAL_TTL_DAYS = 10
export const MIN_ATTRIBUTION_SAMPLE = 5
export const ACTIVE_SIGNAL_STATUSES = ['pending', 'survived'] as const

const BEARISH_SIGNAL_TYPES = new Set([
  'utad',
  'bc',
  'sow',
  'lpsy',
  'distribution',
  'markdown',
  'sell',
  'short',
])

export interface SignalRecord {
  id: string
  code: string
  name: string
  market: 'us' | 'crypto'
  signal_type: string
  direction: SignalDirection
  signal_date: string
  recommend_date: number
  status: SignalStatus
  source: SignalSource
  signal_score: number | null
  initial_price: number | null
  current_price: number | null
  change_pct: number | null
  mfe_pct: number | null
  mae_pct: number | null
  days_elapsed: number
  ttl_days: number
  is_ai_recommended: boolean
  phase: string | null
  action: string | null
  support: string | null
  resistance: string | null
  reason: string
  outcomes: Record<string, number | null>
  confirm_date: string | null
  expire_date: string | null
  confirm_reason: string | null
  created_at: string
  updated_at: string
  last_repriced_at: string | null
}

export interface CreateSignalInput {
  code: string
  name?: string | null
  signal_type?: string | null
  direction?: SignalDirection | null
  signal_date?: string | null
  source?: SignalSource
  signal_score?: number | null
  initial_price?: number | null
  ttl_days?: number | null
  is_ai_recommended?: boolean
  phase?: string | null
  action?: string | null
  support?: string | null
  resistance?: string | null
  reason?: string | null
}

export interface AttributionMetricStats {
  count: number
  avg_return_pct: number
  median_return_pct: number
  win_rate_pct: number
  big_win_rate_pct: number
  big_loss_rate_pct: number
  avg_drawdown_pct: number | null
}

export interface LocalAttributionReport {
  report_date: string
  market: string
  window_start: string
  window_end: string
  horizons: number[]
  signal_stats_json: Record<string, Record<string, AttributionMetricStats>>
  score_bucket_stats_json: Record<string, unknown>
  shadow_diff_stats_json: Record<string, unknown>
  top_winners_json: Array<Record<string, unknown>>
  top_losers_json: Array<Record<string, unknown>>
  recommendations_json: Array<Record<string, unknown>>
  created_at: string
}

export function normalizeSignalType(raw: string | null | undefined): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .slice(0, 40)
  return cleaned || 'observation'
}

export function inferSignalDirection(signalType: string, explicit?: SignalDirection | null): SignalDirection {
  if (explicit === 'bullish' || explicit === 'bearish') return explicit
  return BEARISH_SIGNAL_TYPES.has(signalType) ? 'bearish' : 'bullish'
}

export function normalizeSignalDate(raw?: string | null, fallback = new Date().toISOString().slice(0, 10)): string {
  const text = String(raw || '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text.slice(0, 10)
  return fallback
}

export function dateToRecommendNumber(isoDate: string): number {
  const digits = isoDate.replaceAll(/[^\d]/g, '')
  return digits.length >= 8 ? Number(digits.slice(0, 8)) : 0
}

export function normalizeSignalScore(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  const normalized = raw > 1 && raw <= 100 ? raw / 100 : raw
  if (normalized < 0 || normalized > 1) return null
  return Number(normalized.toFixed(4))
}

function positiveOrNull(raw: number | null | undefined): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null
}

function pctReturn(base: number, target: number): number {
  return Number((((target - base) / base) * 100).toFixed(2))
}

function emptyOutcomes(): Record<string, number | null> {
  return Object.fromEntries(SIGNAL_HORIZONS.map((h) => [String(h), null]))
}

export function buildSignalRecord(input: CreateSignalInput, nowIso = new Date().toISOString()): SignalRecord {
  const rawCode = normalizeCode(input.code)
  if (!rawCode || !isSupportedKlineCode(rawCode)) {
    throw new Error(`仅支持美股与加密货币代码，不支持: ${input.code}`)
  }
  const code = normalizeTradingViewSymbol(rawCode)
  const signalType = normalizeSignalType(input.signal_type)
  const signalDate = normalizeSignalDate(input.signal_date, nowIso.slice(0, 10))
  const initialPrice = positiveOrNull(input.initial_price)
  const ttlRaw = Number(input.ttl_days)
  const ttlDays = Number.isFinite(ttlRaw) && ttlRaw >= 1 ? Math.min(Math.trunc(ttlRaw), 90) : DEFAULT_SIGNAL_TTL_DAYS
  return {
    id: crypto.randomUUID(),
    code,
    name: String(input.name || '').trim().slice(0, 80) || code,
    market: detectMarket(code),
    signal_type: signalType,
    direction: inferSignalDirection(signalType, input.direction),
    signal_date: signalDate,
    recommend_date: dateToRecommendNumber(signalDate),
    status: 'pending',
    source: input.source || 'manual',
    signal_score: normalizeSignalScore(input.signal_score),
    initial_price: initialPrice,
    current_price: initialPrice,
    change_pct: initialPrice ? 0 : null,
    mfe_pct: null,
    mae_pct: null,
    days_elapsed: 0,
    ttl_days: ttlDays,
    is_ai_recommended: Boolean(input.is_ai_recommended),
    phase: input.phase ? String(input.phase).trim().slice(0, 120) : null,
    action: input.action ? String(input.action).trim().slice(0, 120) : null,
    support: input.support ? String(input.support).trim().slice(0, 64) : null,
    resistance: input.resistance ? String(input.resistance).trim().slice(0, 64) : null,
    reason: String(input.reason || '').trim().slice(0, 500),
    outcomes: emptyOutcomes(),
    confirm_date: null,
    expire_date: null,
    confirm_reason: null,
    created_at: nowIso,
    updated_at: nowIso,
    last_repriced_at: null,
  }
}

export function isActiveSignalStatus(status: SignalStatus): boolean {
  return status === 'pending' || status === 'survived'
}

export function evaluateSignalWithBars(
  record: SignalRecord,
  bars: TradingViewBar[],
  nowIso = new Date().toISOString(),
): SignalRecord {
  const sorted = [...bars]
    .filter((b) => b.close > 0 && b.date)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (sorted.length === 0) return record

  const exactBar = sorted.find((b) => b.date.slice(0, 10) === record.signal_date)
  const initialPrice = positiveOrNull(record.initial_price) ?? positiveOrNull(exactBar?.close)
  if (!initialPrice) return record

  const forward = sorted.filter((b) => b.date.slice(0, 10) > record.signal_date)
  const latest = forward.at(-1) ?? exactBar ?? sorted.at(-1)!
  const currentPrice = latest.close
  const changePct = pctReturn(initialPrice, currentPrice)
  const daysElapsed = forward.length
  const outcomes = { ...emptyOutcomes(), ...record.outcomes }
  for (const h of SIGNAL_HORIZONS) {
    const bar = forward[h - 1]
    outcomes[String(h)] = bar ? pctReturn(initialPrice, bar.close) : null
  }
  const mfePct = forward.length > 0 ? Math.max(...forward.map((b) => pctReturn(initialPrice, b.high || b.close))) : null
  const maePct = forward.length > 0 ? Math.min(...forward.map((b) => pctReturn(initialPrice, b.low || b.close))) : null
  const transition = nextSignalLifecycle(record, { daysElapsed, changePct, mfePct, maePct, latestDate: latest.date.slice(0, 10) })

  return {
    ...record,
    initial_price: initialPrice,
    current_price: currentPrice,
    change_pct: changePct,
    mfe_pct: mfePct,
    mae_pct: maePct,
    days_elapsed: daysElapsed,
    outcomes,
    ...transition,
    updated_at: nowIso,
    last_repriced_at: nowIso,
  }
}

function nextSignalLifecycle(
  record: SignalRecord,
  metrics: { daysElapsed: number; changePct: number; mfePct: number | null; maePct: number | null; latestDate: string },
): Pick<SignalRecord, 'status' | 'confirm_date' | 'expire_date' | 'confirm_reason'> {
  if (!isActiveSignalStatus(record.status) || metrics.daysElapsed < 1) {
    return {
      status: record.status,
      confirm_date: record.confirm_date,
      expire_date: record.expire_date,
      confirm_reason: record.confirm_reason,
    }
  }
  const directionalReturn = record.direction === 'bearish' ? -metrics.changePct : metrics.changePct
  const adverseMove = record.direction === 'bearish'
    ? (metrics.mfePct ?? 0)
    : -(metrics.maePct ?? 0)
  if (adverseMove >= 8) {
    return {
      status: 'expired',
      confirm_date: null,
      expire_date: metrics.latestDate,
      confirm_reason: `逆向波动达 ${adverseMove.toFixed(1)}%，触发失效阈值`,
    }
  }
  if (directionalReturn >= 5) {
    return {
      status: 'confirmed',
      confirm_date: metrics.latestDate,
      expire_date: null,
      confirm_reason: `顺向走强 ${directionalReturn.toFixed(1)}%，确认有效`,
    }
  }
  if (metrics.daysElapsed >= record.ttl_days && directionalReturn <= 0) {
    return {
      status: 'expired',
      confirm_date: null,
      expire_date: metrics.latestDate,
      confirm_reason: `持有 ${metrics.daysElapsed} 个交易日未走出顺向收益`,
    }
  }
  return { status: 'survived', confirm_date: null, expire_date: null, confirm_reason: null }
}

export function toRecommendationRow(record: SignalRecord): Record<string, unknown> {
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    market: record.market,
    recommend_date: record.recommend_date,
    recommend_count: 1,
    initial_price: record.initial_price,
    current_price: record.current_price,
    change_pct: record.change_pct,
    mfe_pct: record.mfe_pct,
    mae_pct: record.mae_pct,
    performance_days: record.days_elapsed,
    is_ai_recommended: record.is_ai_recommended,
    rag_vetoed: false,
    funnel_score: record.signal_score,
    recommend_reason: record.reason || `${record.source}:${record.signal_type}`,
    candidate_lane: record.signal_type,
    entry_type: record.direction,
    signal_key: record.signal_type,
    candidate_status: record.status,
    source_type: 'recommendation_tracking',
    signal_source: record.source,
    signal_status: record.status,
    signal_type: record.signal_type,
    phase: record.phase,
    action: record.action,
  }
}

export function toSignalPendingRow(record: SignalRecord): Record<string, unknown> {
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    market: record.market,
    signal_type: record.signal_type,
    signal_date: record.signal_date,
    status: record.status,
    signal_score: record.signal_score,
    snap_close: record.initial_price,
    days_elapsed: record.days_elapsed,
    ttl_days: record.ttl_days,
    confirm_date: record.confirm_date,
    expire_date: record.expire_date,
    confirm_reason: record.confirm_reason,
    candidate_lane: record.signal_type,
    entry_type: record.direction,
    signal_key: record.signal_type,
    candidate_status: record.status,
    source_type: 'signal_pending',
    signal_source: record.source,
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return Number(sorted[mid]!.toFixed(2))
  return Number((((sorted[mid - 1]! + sorted[mid]!) / 2)).toFixed(2))
}

function computeStats(rows: SignalRecord[], horizon: number): AttributionMetricStats | null {
  const hKey = String(horizon)
  const matured = rows
    .map((row) => ({ row, ret: row.outcomes[hKey] }))
    .filter((entry): entry is { row: SignalRecord; ret: number } => typeof entry.ret === 'number' && Number.isFinite(entry.ret))
  if (matured.length === 0) return null
  const oriented = matured.map(({ row, ret }) => (row.direction === 'bearish' ? -ret : ret))
  const avg = oriented.reduce((s, v) => s + v, 0) / oriented.length
  const wins = oriented.filter((v) => v > 0).length
  const bigWins = oriented.filter((v) => v >= 8).length
  const bigLosses = oriented.filter((v) => v <= -8).length
  const drawdowns = matured
    .map(({ row }) => (row.direction === 'bearish' ? (row.mfe_pct != null ? -row.mfe_pct : null) : row.mae_pct))
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  return {
    count: matured.length,
    avg_return_pct: Number(avg.toFixed(2)),
    median_return_pct: median(oriented),
    win_rate_pct: Number(((wins / matured.length) * 100).toFixed(1)),
    big_win_rate_pct: Number(((bigWins / matured.length) * 100).toFixed(1)),
    big_loss_rate_pct: Number(((bigLosses / matured.length) * 100).toFixed(1)),
    avg_drawdown_pct: drawdowns.length > 0 ? Number((drawdowns.reduce((s, v) => s + v, 0) / drawdowns.length).toFixed(2)) : null,
  }
}

function buildCoverageMap(rows: SignalRecord[]): Record<string, Record<string, Record<string, unknown>>> {
  const groups: Record<string, Map<string, SignalRecord[]>> = {
    signal_type: new Map(),
    selection_mode: new Map(),
    candidate_lane: new Map(),
  }
  for (const row of rows) {
    const entries: Array<[string, string]> = [
      ['signal_type', row.signal_type],
      ['selection_mode', row.source],
      ['candidate_lane', row.market],
    ]
    for (const [group, key] of entries) {
      const map = groups[group]!
      map.set(key, [...(map.get(key) || []), row])
    }
  }
  const out: Record<string, Record<string, Record<string, unknown>>> = {}
  for (const [group, map] of Object.entries(groups)) {
    out[group] = {}
    for (const [value, items] of map.entries()) {
      const pct = (h: number) => Number(((items.filter((r) => typeof r.outcomes[String(h)] === 'number').length / items.length) * 100).toFixed(1))
      const withAny = items.filter((r) => SIGNAL_HORIZONS.some((h) => typeof r.outcomes[String(h)] === 'number')).length
      out[group]![value] = {
        observations: items.length,
        with_any_outcome: withAny,
        outcome_coverage_pct: Number(((withAny / items.length) * 100).toFixed(1)),
        latest_trade_date: [...items].sort((a, b) => b.signal_date.localeCompare(a.signal_date))[0]?.signal_date || '',
        h1_coverage_pct: pct(1),
        h3_coverage_pct: pct(3),
        h5_coverage_pct: pct(5),
        h10_coverage_pct: pct(10),
        h20_coverage_pct: pct(20),
      }
    }
  }
  return out
}

function buildRecommendations(
  signalStats: Record<string, Record<string, AttributionMetricStats>>,
  horizon: number,
): Array<Record<string, unknown>> {
  const hKey = String(horizon)
  const actions: Array<Record<string, unknown>> = []
  for (const [signalType, byHorizon] of Object.entries(signalStats)) {
    const stats = byHorizon[hKey]
    if (!stats || stats.count < MIN_ATTRIBUTION_SAMPLE) continue
    if (stats.avg_return_pct <= -1 && stats.win_rate_pct < 45) {
      actions.push({
        type: 'signal_action',
        action: 'downweight',
        horizon: hKey,
        target: signalType,
        weight_multiplier: 0.7,
        evidence: stats,
        reason: `本地样本 ${stats.count} 笔，${horizon}日均收益 ${stats.avg_return_pct}% / 胜率 ${stats.win_rate_pct}%（未扣滑点手续费），疑似噪音信号`,
      })
    } else if (stats.avg_return_pct >= 1.5 && stats.win_rate_pct >= 55) {
      actions.push({
        type: 'signal_action',
        action: 'boost',
        horizon: hKey,
        target: signalType,
        weight_multiplier: 1.2,
        evidence: stats,
        reason: `本地样本 ${stats.count} 笔，${horizon}日均收益 +${stats.avg_return_pct}% / 胜率 ${stats.win_rate_pct}%（未扣滑点手续费），暂具正向统计特征`,
      })
    }
  }
  return actions
}

function outcomeRow(row: SignalRecord, ret: number): Record<string, unknown> {
  return {
    trade_date: row.signal_date,
    code: row.code,
    name: row.name,
    signal_type: row.signal_type,
    track: row.market,
    return_pct: ret,
    selection_mode: row.source,
    candidate_lane: row.signal_type,
    entry_type: row.direction,
  }
}

export function buildLocalAttributionReport(
  signals: SignalRecord[],
  options: { windowDays?: number; now?: Date } = {},
): LocalAttributionReport {
  const now = options.now ?? new Date()
  const windowDays = Math.max(7, Math.min(Math.trunc(options.windowDays ?? 90), 365))
  const windowEnd = now.toISOString().slice(0, 10)
  const startDt = new Date(now.getTime() - windowDays * 86_400_000)
  const windowStart = startDt.toISOString().slice(0, 10)
  const inWindow = signals.filter((row) => row.signal_date >= windowStart && row.signal_date <= windowEnd)

  const bySignal = new Map<string, SignalRecord[]>()
  for (const row of inWindow) {
    bySignal.set(row.signal_type, [...(bySignal.get(row.signal_type) || []), row])
  }
  const signalStats: Record<string, Record<string, AttributionMetricStats>> = {}
  for (const [signalType, rows] of bySignal.entries()) {
    const horizonMap: Record<string, AttributionMetricStats> = {}
    for (const h of SIGNAL_HORIZONS) {
      const s = computeStats(rows, h)
      if (s) horizonMap[String(h)] = s
    }
    if (Object.keys(horizonMap).length > 0) signalStats[signalType] = horizonMap
  }

  const ranked = inWindow
    .map((row) => {
      const rawRet = row.outcomes['5'] ?? row.change_pct
      if (typeof rawRet !== 'number' || !Number.isFinite(rawRet)) return null
      return outcomeRow(row, row.direction === 'bearish' ? Number((-rawRet).toFixed(2)) : rawRet)
    })
    .filter((item): item is Record<string, unknown> => item !== null)
    .sort((a, b) => Number(b.return_pct) - Number(a.return_pct))

  const recommendations = buildRecommendations(signalStats, 5)
  const matured5 = inWindow.filter((r) => typeof r.outcomes['5'] === 'number').length
  const noiseCount = recommendations.filter((r) => r.action === 'downweight').length
  const hasEnough = matured5 >= MIN_ATTRIBUTION_SAMPLE
  const status = hasEnough ? (recommendations.length > 0 ? 'candidate' : 'hold') : 'insufficient_sample'
  const summary = hasEnough
    ? `本地累计 ${inWindow.length} 笔信号（5日成熟样本 ${matured5} 笔），检出 ${noiseCount} 类疑似噪音信号；收益为原始收盘涨跌，未扣手续费/滑点。`
    : `样本不足（当前 ${inWindow.length} 笔 / 5日成熟样本 ${matured5} 笔，至少需 ${MIN_ATTRIBUTION_SAMPLE} 笔才生成调权建议）。`

  return {
    report_date: windowEnd,
    market: 'us_crypto',
    window_start: windowStart,
    window_end: windowEnd,
    horizons: [...SIGNAL_HORIZONS],
    signal_stats_json: signalStats,
    score_bucket_stats_json: {
      _observation_coverage: buildCoverageMap(inWindow),
    },
    shadow_diff_stats_json: {
      count: inWindow.length,
      policy_governor: {
        status,
        horizon: '5',
        auto_apply: false,
        mode_recommendation: 'keep_shadow',
        next_action: hasEnough ? 'manual_review_local_signals' : 'collect_more_samples',
        next_action_summary: hasEnough ? '复核疑似噪音信号并结合滑点/手续费成本做人工筛选' : '继续通过 TradingView Webhook / 读盘室分析 / 手动录入累积样本并刷新收益',
        promotion_status: 'local_selfhost_observe',
        promotion_checklist: [
          { key: 'matured_5d_sample', status: hasEnough ? 'pass' : 'review', summary: `5日成熟样本 ${matured5}/${MIN_ATTRIBUTION_SAMPLE}` },
          { key: 'cost_adjustment', status: 'review', summary: '当前统计未扣除美股/加密交易滑点与手续费' },
        ],
        summary,
        signal_actions: recommendations,
      },
      policy_execution_state: {
        funnel_dynamic_policy: 'off',
        horizon: '5',
        scope: 'local_selfhost',
        active_scope: '本地美股/加密信号账本（仅观察，不自动改仓）',
        formal_dynamic_allowed: false,
        formal_dynamic_block_reason: '自托管本地模式只提供归因观察与噪音标记，不自动执行调权',
        signal_action_count: recommendations.length,
        selection_action_count: 0,
        action_details: recommendations,
      },
      policy_operations_brief: {
        operator_summary: summary,
        selection_action_count: 0,
        selection_action_summary: `噪音标记=${noiseCount}`,
      },
      latest: { diff_added_sample: [], diff_removed_sample: [] },
    },
    top_winners_json: ranked.slice(0, 10),
    top_losers_json: [...ranked].reverse().slice(0, 10),
    recommendations_json: recommendations,
    created_at: now.toISOString(),
  }
}

export function deriveSignalCaptureFromAnalysis(input: {
  code: string
  name: string | null
  phase: string
  confidence: number | null
  support: string | null
  resistance: string | null
  action: string
  summary: string
  latestDate: string | null
  latestClose: number | null
  events?: Array<{ date: string; term: string; reason: string }> | null
}): CreateSignalInput | null {
  if (!input.latestDate || !input.latestClose || input.latestClose <= 0) return null
  if (!isSupportedKlineCode(input.code)) return null
  const recentEvent = (input.events || [])
    .filter((ev) => ev.date && ev.term)
    .sort((a, b) => b.date.localeCompare(a.date))[0]
  const signalType = recentEvent ? normalizeSignalType(recentEvent.term) : 'analyze_stock'
  const signalDate = recentEvent && recentEvent.date >= input.latestDate.slice(0, 10)
    ? recentEvent.date
    : input.latestDate.slice(0, 10)
  return {
    code: input.code,
    name: input.name,
    signal_type: signalType,
    signal_date: signalDate,
    source: 'analyze_stock',
    signal_score: input.confidence,
    initial_price: input.latestClose,
    is_ai_recommended: false,
    phase: input.phase,
    action: input.action,
    support: input.support,
    resistance: input.resistance,
    reason: recentEvent ? `${recentEvent.term}: ${recentEvent.reason}` : input.summary.slice(0, 200),
  }
}
