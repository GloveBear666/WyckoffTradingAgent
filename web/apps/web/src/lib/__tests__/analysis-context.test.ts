import { describe, expect, it } from 'vitest'
import { buildStockAnalysisContextPack, formatAnalysisContextPack } from '@wyckoff/shared'

describe('analysis context pack', () => {
  it('summarizes technical data and provenance for TradingView input', () => {
    const pack = buildStockAnalysisContextPack({
      symbol: 'NASDAQ:AAPL',
      name: 'Apple',
      kline: [
        { date: '2026-07-10', open: 100, high: 105, low: 99, close: 104, volume: 1000 },
        { date: '2026-07-13', open: 104, high: 108, low: 103, close: 106, volume: 1200 },
      ],
      dataQuality: {
        source: 'tradingview',
        latestTradingDate: '2026-07-13',
        coverageStart: '2026-07-10',
        coverageEnd: '2026-07-13',
        requestedRows: 320,
        returnedRows: 2,
        isComplete: false,
        fallbackUsed: false,
      },
      valueSnapshot: {
        symbol: 'NASDAQ:AAPL',
        source: 'tradingview',
        metrics: { period_end: '2026-03-31', roe: 18.2 },
      },
    })

    expect(pack.technical.latestClose).toBe(106)
    expect(pack.technical.changePct).toBeCloseTo(1.923, 2)
    expect(pack.technical.ma20).toBe(105)
    expect(pack.evidence).toHaveLength(2)
    expect(formatAnalysisContextPack(pack)).toContain('market_data | tradingview | NASDAQ:AAPL | 2026-07-13')
    expect(formatAnalysisContextPack(pack)).toContain('fundamental_data | tradingview | NASDAQ:AAPL | 2026-03-31')
  })

  it('notes excluded incomplete crypto bar in context summary and evidence', () => {
    const pack = buildStockAnalysisContextPack({
      symbol: 'BINANCE:BTCUSDT',
      name: 'BTC/USDT',
      kline: [
        { date: '2026-12-30', open: 100, high: 105, low: 99, close: 104, volume: 1000 },
        { date: '2026-12-31', open: 104, high: 108, low: 103, close: 106, volume: 1200 },
      ],
      dataQuality: {
        source: 'tradingview',
        latestTradingDate: '2026-12-31',
        coverageStart: '2026-12-30',
        coverageEnd: '2026-12-31',
        requestedRows: 320,
        returnedRows: 2,
        isComplete: false,
        fallbackUsed: false,
        excludedIncompleteDate: '2027-01-01',
      },
      valueSnapshot: { symbol: 'BINANCE:BTCUSDT', source: 'none', metrics: null },
    })

    const formatted = formatAnalysisContextPack(pack)
    expect(formatted).toContain('已排除未完成K线 2027-01-01（UTC）')
  })
})
