import { describe, expect, it } from 'vitest'
import { formatMarketWatchContext, readFreshMarketWatchSnapshot, selectMarketWatchCodes, type MarketWatchSnapshot } from '@wyckoff/shared'

const requestedCodes = ['NASDAQ:AAPL', 'BINANCE:BTCUSDT']
const fetchedAt = '2026-07-18T10:00:00.000Z'

function snapshot(): MarketWatchSnapshot {
  return {
    state: 'ready',
    source: 'tradingview',
    requestedCodes,
    fetchedAt,
    fromCache: false,
    quotes: [
      { requestedCode: 'NASDAQ:AAPL', symbol: 'NASDAQ:AAPL', price: 210, changePct: 1.2, previousClose: 207.5, volume: 100, asOf: fetchedAt },
      { requestedCode: 'BINANCE:BTCUSDT', symbol: 'BINANCE:BTCUSDT', price: 92000, changePct: -0.5, previousClose: 92460, volume: 200, asOf: fetchedAt },
    ],
  }
}

describe('market watch cache validation', () => {
  it('accepts a fresh TradingView snapshot for the same basket', () => {
    const result = readFreshMarketWatchSnapshot(snapshot(), requestedCodes, Date.parse(fetchedAt) + 30_000)
    expect(result?.fromCache).toBe(true)
    expect(result?.source).toBe('tradingview')
    expect(result?.requestedCodes).toEqual(requestedCodes)
  })

  it('rejects stale or mismatched snapshots', () => {
    expect(readFreshMarketWatchSnapshot(snapshot(), requestedCodes, Date.parse(fetchedAt) + 45_001)).toBeNull()
    expect(readFreshMarketWatchSnapshot(snapshot(), ['NASDAQ:AAPL'], Date.parse(fetchedAt) + 1_000)).toBeNull()
  })

  it('injects only relevant quotes unless the user asks for a reading-basket review', () => {
    expect(selectMarketWatchCodes(requestedCodes, '重点读一下 NASDAQ:AAPL')).toEqual(['NASDAQ:AAPL'])
    expect(selectMarketWatchCodes([{ code: 'NASDAQ:NVDA', name: 'NVIDIA' }], '看看 NVIDIA')).toEqual(['NASDAQ:NVDA'])
    expect(selectMarketWatchCodes(requestedCodes, '复盘我的观察篮')).toEqual(requestedCodes)
    expect(selectMarketWatchCodes(requestedCodes, '解释一下威科夫的弹簧')).toEqual([])
    const full = formatMarketWatchContext({ ...snapshot(), fromCache: false }, ['NASDAQ:AAPL'])
    expect(full).toContain('NASDAQ:AAPL')
    expect(full).not.toContain('BINANCE:BTCUSDT |')
    expect(full).toContain('TradingView')
  })
})
