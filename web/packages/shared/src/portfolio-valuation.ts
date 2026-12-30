import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePortfolioCode } from './agent-market'
import { fetchTradingViewQuotes, normalizeTradingViewSymbol } from './tradingview'

export interface PortfolioEquityRefresh {
  ok: boolean
  totalEquity: number | null
  message: string
}

interface RefreshDeps {
  supabase: SupabaseClient
  fetch: typeof globalThis.fetch
}

interface ValuationPosition {
  code: string
  shares: number
}

export async function refreshPortfolioTotalEquity(
  deps: RefreshDeps,
  userId: string,
): Promise<PortfolioEquityRefresh> {
  try {
    const portfolioId = `USER_LIVE:${userId}`
    const [portfolio, positionsResult] = await Promise.all([
      deps.supabase.from('portfolios').select('free_cash').eq('portfolio_id', portfolioId).single(),
      deps.supabase.from('portfolio_positions').select('code, shares').eq('portfolio_id', portfolioId),
    ])
    const readError = portfolio.error?.message || positionsResult.error?.message
    if (readError) return failedRefresh(readError)
    const positions = normalizePositions(positionsResult.data || [])
    const freeCash = Number(portfolio.data?.free_cash || 0)
    const totalEquity = positions.length === 0
      ? roundMoney(freeCash)
      : await valuePositions(deps.fetch, freeCash, positions)
    const updated = await deps.supabase
      .from('portfolios')
      .update({ total_equity: totalEquity, updated_at: new Date().toISOString() })
      .eq('portfolio_id', portfolioId)
    if (updated.error) return failedRefresh(updated.error.message)
    return { ok: true, totalEquity, message: `总权益已刷新为 $${totalEquity.toLocaleString()}` }
  } catch (error) {
    return failedRefresh(error instanceof Error ? error.message : String(error || '未知错误'))
  }
}

async function valuePositions(
  fetcher: typeof globalThis.fetch,
  freeCash: number,
  positions: ValuationPosition[],
): Promise<number> {
  const quotes = await fetchTradingViewQuotes(positions.map((p) => p.code), fetcher)
  let positionsValue = 0
  const missing: string[] = []
  for (const position of positions) {
    const tvSym = normalizeTradingViewSymbol(position.code)
    const price = quotes[tvSym]?.close ?? 0
    if (!Number.isFinite(price) || price <= 0) missing.push(position.code)
    else positionsValue += position.shares * price
  }
  if (missing.length > 0) throw new Error(`TradingView 缺少完整行情: ${missing.join(', ')}`)
  return roundMoney(freeCash + positionsValue)
}

function normalizePositions(rows: { code?: unknown; shares?: unknown }[]): ValuationPosition[] {
  return rows.flatMap((row) => {
    const code = normalizePortfolioCode(String(row.code || ''))
    const shares = Number(row.shares || 0)
    return code && Number.isFinite(shares) && shares > 0 ? [{ code, shares }] : []
  })
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function failedRefresh(message: string): PortfolioEquityRefresh {
  return { ok: false, totalEquity: null, message: `总权益刷新失败：${message}` }
}
