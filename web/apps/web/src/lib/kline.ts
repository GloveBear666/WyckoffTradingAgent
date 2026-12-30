import { buildKlineDataQuality, isSupportedKlineCode, normalizePortfolioCode } from '@wyckoff/shared'
import type { KlineDataQuality, KlineRow } from '@wyckoff/shared'

import { apiUrl } from './api-url'
import { isSelfHostWeb, supabase } from './supabase'

export async function fetchKlineViaTradingView(code: string, bars = 320, interval = '1D'): Promise<KlineRow[]> {
  if (!isSupportedKlineCode(code)) {
    throw new Error(`当前系统仅支持美股与加密货币（如 AAPL / NVDA / BTCUSDT / ETHUSDT），不支持标的：${code}`)
  }
  const symbol = normalizePortfolioCode(code) || code.trim().toUpperCase()
  const params = new URLSearchParams({ symbol, interval, bars: String(bars) })
  const resp = await fetch(apiUrl(`/api/market/klines?${params}`))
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

// Backward-compatible alias so callers do not break while switching completely to TradingView.
export async function fetchKlineViaTickFlow(code: string, _apiKey?: string): Promise<KlineRow[]> {
  return fetchKlineViaTradingView(code)
}

export async function getUserDataKeys(userId: string): Promise<{
  tradingviewSessionId: string | null
  tickflow: string | null
  tushare: string | null
}> {
  if (isSelfHostWeb) {
    const resp = await fetch(apiUrl('/api/settings')).catch(() => null)
    const data = resp?.ok ? ((await resp.json().catch(() => ({}))) as Record<string, unknown>) : {}
    return {
      tradingviewSessionId: String(data.tradingview_session_id || '').trim() || 'public',
      tickflow: null,
      tushare: null,
    }
  }
  const { data } = await supabase
    .from('user_settings')
    .select('tradingview_session_id, tickflow_api_key, tushare_token')
    .eq('user_id', userId)
    .single()
  return {
    tradingviewSessionId: String((data as Record<string, unknown> | null)?.tradingview_session_id || '').trim() || 'public',
    tickflow: String(data?.tickflow_api_key || '').trim() || null,
    tushare: String(data?.tushare_token || '').trim() || null,
  }
}

export async function fetchKlineWithQuality(
  code: string,
  _keys: { tradingviewSessionId?: string | null; tickflow?: string | null; tushare?: string | null } = {},
  _userId = '',
): Promise<{ data: KlineRow[]; quality: KlineDataQuality }> {
  const rows = await fetchKlineViaTradingView(code, 320, '1D')
  if (!rows.length) {
    throw new Error(`无法从 TradingView 获取 ${code} 的 K 线数据，请检查标的代码或 TradingView 订阅状态。`)
  }
  return { data: rows, quality: buildKlineDataQuality('tradingview', 320, rows) }
}

export async function fetchKline(
  code: string,
  keys: { tradingviewSessionId?: string | null; tickflow?: string | null; tushare?: string | null } = {},
  userId = '',
): Promise<KlineRow[]> {
  return (await fetchKlineWithQuality(code, keys, userId)).data
}
