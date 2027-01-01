import { TV_MAX_BARS, buildKlineDataQuality, detectTradingViewMarket, dropIncompleteCryptoBars, isSupportedKlineCode, normalizePortfolioCode } from '@wyckoff/shared'
import type { KlineDataQuality, KlineRow } from '@wyckoff/shared'

import { apiFetch } from './api-url'
import { isSelfHostWeb, supabase } from './supabase'

export async function fetchKlineViaTradingView(
  code: string,
  bars = 320,
  interval = '1D',
  session: 'regular' | 'extended' = 'regular',
): Promise<KlineRow[]> {
  if (!isSupportedKlineCode(code)) {
    throw new Error(`当前系统仅支持美股与加密货币（如 AAPL / NVDA / BTCUSDT / ETHUSDT），不支持标的：${code}`)
  }
  const symbol = normalizePortfolioCode(code) || code.trim().toUpperCase()
  const params = new URLSearchParams({ symbol, interval, bars: String(bars) })
  if (session === 'extended') params.set('session', 'extended')
  const resp = await apiFetch(`/api/market/klines?${params}`)
  const payload = (await resp.json().catch(() => null)) as { data?: KlineRow[]; error?: string } | null
  if (!resp.ok) {
    throw new Error(payload?.error || `TradingView K线拉取失败 (${resp.status})`)
  }
  const rows = Array.isArray(payload?.data) ? payload.data : []
  return rows
    .map((r) => ({
      date: String(r.date || ''),
      open: Number(r.open || 0),
      high: Number(r.high || 0),
      low: Number(r.low || 0),
      close: Number(r.close || 0),
      volume: Number(r.volume || 0),
    }))
    .filter((d) => d.date && d.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-bars)
}

export async function getUserDataKeys(userId: string): Promise<{
  tradingviewSessionId: string | null
}> {
  if (isSelfHostWeb) {
    const resp = await apiFetch('/api/settings').catch(() => null)
    const data = resp?.ok ? ((await resp.json().catch(() => ({}))) as Record<string, unknown>) : {}
    return {
      tradingviewSessionId: String(data.tradingview_session_id || '').trim() || 'public',
    }
  }
  const { data } = await supabase
    .from('user_settings')
    .select('tradingview_session_id')
    .eq('user_id', userId)
    .single()
  return {
    tradingviewSessionId: String((data as Record<string, unknown> | null)?.tradingview_session_id || '').trim() || 'public',
  }
}

export async function fetchKlineWithQuality(
  code: string,
  _keys: { tradingviewSessionId?: string | null } = {},
  _userId = '',
  options: { bars?: number; interval?: string; session?: 'regular' | 'extended' } = {},
): Promise<{ data: KlineRow[]; quality: KlineDataQuality }> {
  const bars = Math.max(10, Math.min(Math.trunc(options.bars ?? 320), TV_MAX_BARS))
  const interval = options.interval || '1D'
  const session = options.session === 'extended' ? 'extended' : 'regular'
  const isCrypto = isSupportedKlineCode(code) && detectTradingViewMarket(code) === 'crypto'
  const fetchBars = isCrypto ? Math.min(bars + 1, TV_MAX_BARS) : bars
  const rawRows = await fetchKlineViaTradingView(code, fetchBars, interval, session)
  if (!rawRows.length) {
    throw new Error(`无法从 TradingView 获取 ${code} 的 K 线数据，请检查标的代码或 TradingView 订阅状态。`)
  }
  const completed = dropIncompleteCryptoBars(code, rawRows, interval)
  const rows = completed.bars.slice(-bars)
  const excludedDate = completed.excludedDates.at(-1) ?? null
  return { data: rows, quality: buildKlineDataQuality('tradingview', bars, rows, false, excludedDate) }
}

export async function fetchKline(
  code: string,
  keys: { tradingviewSessionId?: string | null } = {},
  userId = '',
): Promise<KlineRow[]> {
  return (await fetchKlineWithQuality(code, keys, userId)).data
}
