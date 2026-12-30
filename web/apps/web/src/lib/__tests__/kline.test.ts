import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchKlineViaTradingView } from '../kline'

describe('kline TradingView loader', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fetches sorted US/Crypto daily bars from /api/market/klines and rejects A-shares', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        data: [
          { date: '2024-01-02', open: 185, high: 187, low: 183, close: 186.5, volume: 1200 },
          { date: '2024-01-01', open: 180, high: 184, low: 179, close: 183.5, volume: 1000 },
        ],
      }),
    }))

    const rows = await fetchKlineViaTradingView('AAPL', 10)
    expect(rows.map((row) => row.date)).toEqual(['2024-01-01', '2024-01-02'])
    expect(rows[0]).toMatchObject({ open: 180, close: 183.5, volume: 1000 })
    await expect(fetchKlineViaTradingView('600519', 10)).rejects.toThrow(/仅支持美股与加密货币/)
  })
})
