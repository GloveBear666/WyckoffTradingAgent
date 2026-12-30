import { describe, expect, it, vi } from 'vitest'
import { refreshPortfolioTotalEquity } from '@wyckoff/shared'

function createSupabase() {
  const updates: Record<string, unknown>[] = []
  const rows: Record<string, unknown> = {
    portfolios: { data: { free_cash: 10_000 }, error: null },
    portfolio_positions: {
      data: [{ code: 'AAPL', shares: 10 }, { code: 'BTCUSDT', shares: 0.5 }],
      error: null,
    },
  }
  return {
    updates,
    client: {
      from(table: string) {
        let result = rows[table]
        const chain = {
          select: vi.fn(() => chain),
          update: vi.fn((payload: Record<string, unknown>) => {
            updates.push(payload)
            result = { data: [payload], error: null }
            return chain
          }),
          eq: vi.fn(() => chain),
          single: vi.fn(async () => result),
          then(resolve: (value: unknown) => void) { resolve(result) },
        }
        return chain
      },
    },
  }
}

describe('refreshPortfolioTotalEquity (TradingView USD valuation)', () => {
  it('uses TradingView scanner quotes for US stocks and Crypto', async () => {
    const supabase = createSupabase()
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/america/scan')) {
        return Response.json({ data: [{ s: 'NASDAQ:AAPL', d: ['AAPL', 'Apple', 198, 202, 197, 200, 1.5, 1000, 200000] }] })
      }
      if (url.includes('/crypto/scan')) {
        return Response.json({ data: [{ s: 'BINANCE:BTCUSDT', d: ['BTCUSDT', 'Bitcoin', 79000, 81000, 78500, 80000, 2.0, 500, 40000000] }] })
      }
      return Response.json({ data: [] })
    })

    const result = await refreshPortfolioTotalEquity(
      { supabase: supabase.client as never, fetch: fetcher as never },
      'u1',
    )

    expect(result).toMatchObject({ ok: true, totalEquity: 52_000 })
    expect(supabase.updates[0]).toMatchObject({ total_equity: 52_000 })
  })

  it('does not overwrite total_equity when any quote is missing', async () => {
    const supabase = createSupabase()
    const fetcher = vi.fn(async () => Response.json({ data: [] }))

    const result = await refreshPortfolioTotalEquity(
      { supabase: supabase.client as never, fetch: fetcher as never },
      'u1',
    )

    expect(result.ok).toBe(false)
    expect(supabase.updates).toEqual([])
  })
})
