import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetStockSearchCacheForTest, resolveStockQuery, searchStocks } from '../market-search'

beforeEach(() => {
  resetStockSearchCacheForTest()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ data: [] }),
  })))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('market search (US & Crypto via TradingView)', () => {
  it('rejects A-share and HK symbols', async () => {
    expect(await resolveStockQuery('601318')).toBeNull()
    expect(await resolveStockQuery('00700.HK')).toBeNull()
    expect(await searchStocks('600519', 3)).toEqual([])
  })

  it('resolves US aliases and tickers to TradingView symbols', async () => {
    const row = await resolveStockQuery('苹果')
    expect(row?.analysisCode).toBe('NASDAQ:AAPL')
    expect(row?.market).toBe('us')
    const nvda = await resolveStockQuery('NVDA')
    expect(nvda?.analysisCode).toBe('NASDAQ:NVDA')
  })

  it('resolves crypto aliases and pairs to TradingView BINANCE symbols', async () => {
    const btc = await resolveStockQuery('比特币')
    expect(btc?.analysisCode).toBe('BINANCE:BTCUSDT')
    expect(btc?.market).toBe('crypto')
    const eth = await resolveStockQuery('ETH-USD')
    expect(eth?.analysisCode).toBe('BINANCE:ETHUSDT')
  })

  it('resolves US ETF aliases to TradingView symbols instead of CN ETFs', async () => {
    const row = await resolveStockQuery('纳指')
    expect(row?.analysisCode).toBe('NASDAQ:QQQ')
    expect(['etf', 'fund']).toContain(row?.assetType)
  })

  it('queries /api/market/search for non-preset symbols', async () => {
    await searchStocks('PLTR', 3)
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/market/search?q=PLTR'))
  })
})
