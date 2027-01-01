import { fetchTradingViewFundamentals } from './tradingview'

export interface FundamentalMetric {
  symbol?: string
  period_end?: string
  announce_date?: string
  eps_basic?: number
  bps?: number
  ocfps?: number
  roe?: number
  roe_diluted?: number
  revenue_yoy?: number
  net_income_yoy?: number
  gross_margin?: number
  net_margin?: number
  debt_to_asset_ratio?: number
  debt_to_equity?: number
  free_cash_flow_margin_ttm?: number
  operating_cash_to_revenue?: number
  inventory_turnover?: number
  earnings_release_date?: string
  earnings_release_next_date?: string
  eps_forecast_next_fq?: number
  relative_volume_intraday?: number
  relative_volume_10d?: number
  vwap?: number
  rsi?: number
  adx?: number
  atr?: number
  volatility_d?: number
  premarket_close?: number
  premarket_change?: number
  premarket_volume?: number
  postmarket_close?: number
  postmarket_change?: number
  postmarket_volume?: number
  recommend_all?: number
  recommendation_mark?: number
  price_target_1y?: number
  price_target_median?: number
}

export type ValueSnapshotReason = 'unsupported-market' | 'missing-source' | 'not-found'

export interface ValueSnapshot {
  symbol: string
  source: 'tradingview' | 'none'
  metrics: FundamentalMetric | null
  reason?: ValueSnapshotReason
  fetched_at?: string
}

type Fetcher = typeof globalThis.fetch

export function normalizeCode(code: string | number): string {
  return String(code ?? '').trim().toUpperCase()
}

export function isCnSymbol(code: string): boolean {
  const c = code.trim().toUpperCase()
  return /^\d{6}(?:\.(?:SH|SZ|BJ))?$/.test(c) || /^(?:SSE|SZSE|BSE):/.test(c)
}

export function isCryptoSymbol(code: string): boolean {
  const c = code.trim().toUpperCase()
  if (/^(?:BINANCE|COINBASE|BYBIT|OKX|KRAKEN|BITSTAMP|BITFINEX|KUCOIN|CRYPTOCAP):/.test(c)) return true
  if (c.endsWith('.CRYPTO') || c.includes('/') || /-USD(T)?$/.test(c)) return true
  if (/^(BTC|ETH|SOL|BNB|XRP|ADA|DOGE|AVAX|DOT|LINK|LTC|BCH|SUI|TON|TRX|ARB|OP|ATOM|UNI|NEAR|APT|FIL|PEPE|SHIB|AAVE|HYPE|TAO|RENDER)$/.test(c)) return true
  return c.length >= 6 && /(USDT|USDC|BUSD)$/.test(c)
}

export function isUsEquitySymbol(code: string): boolean {
  const c = code.trim().toUpperCase()
  if (!c || isCnSymbol(c) || isCryptoSymbol(c) || /\.(SH|SZ|BJ|HK)$/.test(c)) return false
  if (/^(?:NASDAQ|NYSE|AMEX|ARCA|BATS|CBOE|TVC|SP|DJ):[A-Z0-9.-]{1,16}$/.test(c)) return true
  return /^[A-Z][A-Z0-9.-]{0,15}(?:\.US)?$/.test(c)
}

export function isSupportedKlineCode(code: string): boolean {
  if (isCnSymbol(code)) return false
  return isUsEquitySymbol(code) || isCryptoSymbol(code)
}

/** Normalize holdings codes for US Equities & Cryptocurrencies only (excludes China A-shares/HK). */
export function normalizePortfolioCode(raw: string | number): string {
  const c = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '')
  if (!c || isCnSymbol(c) || /\.(SH|SZ|BJ|HK)$/.test(c)) return ''
  if (isCryptoSymbol(c)) {
    if (c.includes(':')) return c
    const clean = c.endsWith('.CRYPTO') ? c.slice(0, -7) : c
    if (clean.includes('-')) {
      const [base, quote] = clean.split('-', 2)
      return quote === 'USD' ? `COINBASE:${base}USD` : `BINANCE:${base}${quote}`
    }
    if (clean.includes('/')) {
      const [base, quote] = clean.split('/', 2)
      return `BINANCE:${base}${quote}`
    }
    return /(USDT|USDC|BUSD|USD)$/.test(clean) ? `BINANCE:${clean}` : `BINANCE:${clean}USDT`
  }
  if (isUsEquitySymbol(c)) {
    if (c.includes(':')) return c
    return c.endsWith('.US') ? c : `${c}.US`
  }
  return ''
}

export function isSupportedPortfolioCode(code: string | number): boolean {
  return Boolean(normalizePortfolioCode(code))
}

export function detectMarket(code: string): 'us' | 'crypto' {
  return isCryptoSymbol(code) ? 'crypto' : 'us'
}

export async function fetchValueSnapshotWithFetch(
  fetcher: Fetcher,
  code: string,
  _keys: { tradingviewSessionId?: string | null } = {},
): Promise<ValueSnapshot> {
  const fetched_at = new Date().toISOString()
  if (!isSupportedKlineCode(code)) {
    return { symbol: code.trim().toUpperCase(), source: 'none', metrics: null, reason: 'unsupported-market', fetched_at }
  }
  const symbol = normalizePortfolioCode(code) || code.trim().toUpperCase()
  try {
    if (typeof globalThis === 'undefined' || !('window' in globalThis)) {
      const raw = await fetchTradingViewFundamentals(symbol, fetcher as typeof globalThis.fetch)
      const metrics = raw ? normalizeFinancialRecord(raw, symbol) : null
      if (metrics) return { symbol, source: 'tradingview', metrics, fetched_at }
      return { symbol, source: 'none', metrics: null, reason: 'not-found', fetched_at }
    }
    const resp = await fetcher(`/api/market/fundamentals?symbol=${encodeURIComponent(symbol)}`)
    if (resp.ok) {
      const payload = (await resp.json()) as Record<string, unknown>
      const raw = (payload.data ?? payload) as Record<string, unknown>
      const metrics = raw ? normalizeFinancialRecord(raw, symbol) : null
      if (metrics) return { symbol, source: 'tradingview', metrics, fetched_at }
    }
  } catch {
    // Fall through to not-found.
  }
  return { symbol, source: 'none', metrics: null, reason: 'not-found', fetched_at }
}

function normalizeFinancialRecord(record: Record<string, unknown>, fallbackSymbol: string): FundamentalMetric | null {
  const metrics: FundamentalMetric = {
    symbol: String(pickMetricValue(record, ['symbol', 'ts_code', 'code']) || fallbackSymbol),
    period_end: normalizeReportDate(pickMetricValue(record, ['period_end', 'end_date', 'report_date'])),
    announce_date: normalizeReportDate(pickMetricValue(record, ['announce_date', 'ann_date'])),
    eps_basic: finiteNumber(pickMetricValue(record, ['eps_basic', 'eps', 'basic_eps'])),
    bps: finiteNumber(pickMetricValue(record, ['bps'])),
    ocfps: finiteNumber(pickMetricValue(record, ['ocfps', 'cfps'])),
    roe: finiteNumber(pickMetricValue(record, ['roe', 'roe_weighted'])),
    roe_diluted: finiteNumber(pickMetricValue(record, ['roe_diluted', 'roe_dt'])),
    revenue_yoy: finiteNumber(pickMetricValue(record, ['revenue_yoy', 'or_yoy'])),
    net_income_yoy: finiteNumber(pickMetricValue(record, ['net_income_yoy', 'netprofit_yoy'])),
    gross_margin: finiteNumber(pickMetricValue(record, ['gross_margin', 'grossprofit_margin'])),
    net_margin: finiteNumber(pickMetricValue(record, ['net_margin', 'netprofit_margin'])),
    debt_to_asset_ratio: finiteNumber(pickMetricValue(record, ['debt_to_asset_ratio', 'debt_to_assets', 'debt_ratio'])),
    debt_to_equity: finiteNumber(pickMetricValue(record, ['debt_to_equity'])),
    free_cash_flow_margin_ttm: finiteNumber(pickMetricValue(record, ['free_cash_flow_margin_ttm'])),
    operating_cash_to_revenue: finiteNumber(pickMetricValue(record, ['operating_cash_to_revenue', 'ocf_to_or'])),
    inventory_turnover: finiteNumber(pickMetricValue(record, ['inventory_turnover', 'inv_turn'])),
    earnings_release_date: normalizeReportDate(pickMetricValue(record, ['earnings_release_date'])),
    earnings_release_next_date: normalizeReportDate(pickMetricValue(record, ['earnings_release_next_date'])),
    eps_forecast_next_fq: finiteNumber(pickMetricValue(record, ['eps_forecast_next_fq'])),
    relative_volume_intraday: finiteNumber(pickMetricValue(record, ['relative_volume_intraday'])),
    relative_volume_10d: finiteNumber(pickMetricValue(record, ['relative_volume_10d'])),
    vwap: finiteNumber(pickMetricValue(record, ['vwap'])),
    rsi: finiteNumber(pickMetricValue(record, ['rsi'])),
    adx: finiteNumber(pickMetricValue(record, ['adx'])),
    atr: finiteNumber(pickMetricValue(record, ['atr'])),
    volatility_d: finiteNumber(pickMetricValue(record, ['volatility_d'])),
    premarket_close: finiteNumber(pickMetricValue(record, ['premarket_close'])),
    premarket_change: finiteNumber(pickMetricValue(record, ['premarket_change'])),
    premarket_volume: finiteNumber(pickMetricValue(record, ['premarket_volume'])),
    postmarket_close: finiteNumber(pickMetricValue(record, ['postmarket_close'])),
    postmarket_change: finiteNumber(pickMetricValue(record, ['postmarket_change'])),
    postmarket_volume: finiteNumber(pickMetricValue(record, ['postmarket_volume'])),
    recommend_all: finiteNumber(pickMetricValue(record, ['recommend_all'])),
    recommendation_mark: finiteNumber(pickMetricValue(record, ['recommendation_mark'])),
    price_target_1y: finiteNumber(pickMetricValue(record, ['price_target_1y'])),
    price_target_median: finiteNumber(pickMetricValue(record, ['price_target_median'])),
  }
  return hasNumericMetric(metrics) ? metrics : null
}

export function pickMetricValue(row: Record<string, unknown>, aliases: string[]): unknown {
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(row, alias)) return row[alias]
    const upper = alias.toUpperCase()
    if (Object.prototype.hasOwnProperty.call(row, upper)) return row[upper]
    const lower = alias.toLowerCase()
    if (Object.prototype.hasOwnProperty.call(row, lower)) return row[lower]
  }
  return undefined
}

export function normalizeReportDate(value: unknown): string | undefined {
  const raw = String(value || '').trim()
  if (!raw) return undefined
  if (/^\d{8}$/.test(raw)) return raw.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10)
  if (/^\d{13}$/.test(raw)) return new Date(Number(raw)).toISOString().slice(0, 10)
  return raw.slice(0, 10)
}

export function finiteNumber(value: unknown): number | undefined {
  if (value == null || value === '') return undefined
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : undefined
}

function hasNumericMetric(metrics: FundamentalMetric): boolean {
  return Object.entries(metrics).some(([key, value]) =>
    key !== 'symbol' && key !== 'period_end' && key !== 'announce_date' && typeof value === 'number')
}

export function firstFinancialObject(value: unknown): Record<string, unknown> | null {
  if (!value) return null
  if (Array.isArray(value)) return value.find((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object' && !Array.isArray(row)) ?? null
  if (typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  return null
}

export function looksLikeFinancialRecord(row: Record<string, unknown>): boolean {
  return [
    'roe', 'ROE', 'roe_weighted', 'ROE_WEIGHTED',
    'net_income_yoy', 'NET_INCOME_YOY', 'netprofit_yoy',
    'gross_margin', 'GROSS_MARGIN', 'grossprofit_margin',
    'debt_to_asset_ratio', 'DEBT_TO_ASSET_RATIO', 'debt_to_assets',
  ].some((field) => Object.prototype.hasOwnProperty.call(row, field))
}

export function findFinancialRecord(payload: unknown, symbol: string): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const root = payload as Record<string, unknown>
  const data = root.data ?? root
  const direct = firstFinancialObject(data)
  if (direct && (Array.isArray(data) || looksLikeFinancialRecord(direct))) return direct
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const table = data as Record<string, unknown>
  const directBySymbol = firstFinancialObject(table[symbol])
  if (directBySymbol) return directBySymbol
  for (const value of Object.values(table)) {
    const row = firstFinancialObject(value)
    if (row) return row
  }
  return null
}
