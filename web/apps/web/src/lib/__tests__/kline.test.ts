import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchKlineViaTradingView, fetchKlineWithQuality } from '../kline'

describe('kline TradingView loader', () => {
  afterEach(() => {
    vi.useRealTimers()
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

  it('excludes forming crypto bar and fetches bars + 1 to keep requested count complete', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T09:20:00Z'))
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        data: Array.from({ length: 11 }, (_, idx) => {
          const day = String(22 + idx).padStart(2, '0')
          const date = idx === 10 ? '2027-01-01' : `2026-12-${day}`
          return { date, open: 100, high: 105, low: 98, close: 101 + idx, volume: idx === 10 ? 200 : 1000 }
        }),
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await fetchKlineWithQuality('BTCUSDT', {}, '', { bars: 10, interval: '1D' })
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('bars=11')
    expect(result.data).toHaveLength(10)
    expect(result.data.at(-1)?.date).toBe('2026-12-31')
    expect(result.quality).toMatchObject({
      latestTradingDate: '2026-12-31',
      returnedRows: 10,
      requestedRows: 10,
      isComplete: true,
      excludedIncompleteDate: '2027-01-01',
    })
  })
})
