import { describe, expect, it, vi } from 'vitest'
import type { StockSearchResult } from '@/lib/market-search'
import {
  WATCHLIST_LIMIT,
  findWatchQuote,
  formatWatchPrice,
  formatWatchTimestamp,
  formatWatchVolume,
  resolveManualWatchTarget,
  summarizeWatchlistQuotes,
  upsertWatchItem,
} from './watchlist-state'
import type { MarketWatchSnapshot } from './types'

const aaplStock: StockSearchResult = {
  analysisCode: 'NASDAQ:AAPL',
  symbol: 'NASDAQ:AAPL',
  code: 'AAPL',
  name: 'Apple Inc.',
  market: 'us',
  assetType: 'stock',
  aliases: [],
}

describe('resolveManualWatchTarget', () => {
  it('uses selected dropdown stock without calling lookup', async () => {
    const lookup = vi.fn(async () => null)
    const res = await resolveManualWatchTarget('NASDAQ:AAPL', aaplStock, lookup)

    expect(res).toEqual({ ok: true, code: 'NASDAQ:AAPL', name: 'Apple Inc.' })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('resolves ticker or alias through lookup and normalizes fallback symbols', async () => {
    const fromLookup = await resolveManualWatchTarget('苹果', null, async () => aaplStock)
    expect(fromLookup).toEqual({ ok: true, code: 'NASDAQ:AAPL', name: 'Apple Inc.' })

    const fallback = await resolveManualWatchTarget('btc', null, async () => null)
    expect(fallback).toEqual({ ok: true, code: 'BINANCE:BTCUSDT', name: '' })

    const explicit = await resolveManualWatchTarget('nyse:tsm', null, async () => null)
    expect(explicit).toEqual({ ok: true, code: 'NYSE:TSM', name: '' })
  })

  it('rejects empty, China/HK, and invalid inputs', async () => {
    expect((await resolveManualWatchTarget('  ', null, async () => null)).ok).toBe(false)
    expect((await resolveManualWatchTarget('600519', null, async () => null)).ok).toBe(false)
    expect((await resolveManualWatchTarget('00700.HK', null, async () => null)).ok).toBe(false)
    expect((await resolveManualWatchTarget('不存在的标的', null, async () => null)).ok).toBe(false)
  })
})

describe('upsertWatchItem', () => {
  it('deduplicates bare ticker against canonical TradingView symbol and keeps existing diagnosis reason', () => {
    const initial = upsertWatchItem([], {
      code: 'AAPL',
      name: '',
      reason: '放量突破箱体',
      source: '个股诊断',
    }, '2026-12-31T01:00:00.000Z')

    const next = upsertWatchItem(initial, {
      code: 'NASDAQ:AAPL',
      name: 'Apple Inc.',
      reason: '',
      source: '手动添加',
    }, '2026-12-31T02:00:00.000Z')

    expect(next).toHaveLength(1)
    expect(next[0]).toMatchObject({
      code: 'NASDAQ:AAPL',
      name: 'Apple Inc.',
      reason: '放量突破箱体',
      source: '手动添加',
      addedAt: '2026-12-31T01:00:00.000Z',
      updatedAt: '2026-12-31T02:00:00.000Z',
    })
  })

  it('caps the basket at WATCHLIST_LIMIT keeping newest items first', () => {
    let list = upsertWatchItem([], { code: 'NASDAQ:S0', reason: '', source: '手动添加' })
    for (let i = 1; i <= WATCHLIST_LIMIT + 2; i += 1) {
      list = upsertWatchItem(list, { code: `NASDAQ:S${i}`, reason: '', source: '手动添加' })
    }
    expect(list).toHaveLength(WATCHLIST_LIMIT)
    expect(list[0]?.code).toBe(`NASDAQ:S${WATCHLIST_LIMIT + 2}`)
  })
})

describe('watchlist display helpers', () => {
  const snapshot: MarketWatchSnapshot = {
    state: 'ready',
    source: 'tradingview',
    requestedCodes: ['AAPL', 'BINANCE:BTCUSDT'],
    fetchedAt: '2026-12-31T03:05:00.000Z',
    fromCache: false,
    quotes: [
      { requestedCode: 'AAPL', symbol: 'NASDAQ:AAPL', price: 234.5, changePct: 1.25, previousClose: 231.6, volume: 12345678, asOf: '2026-12-31T03:04:00.000Z' },
      { requestedCode: 'BINANCE:BTCUSDT', symbol: 'BINANCE:BTCUSDT', price: 94210.55, changePct: -0.8, previousClose: 94970.1, volume: 2450.75, asOf: null },
    ],
  }

  it('matches quotes by canonical symbol when requestedCode format differs', () => {
    expect(findWatchQuote('NASDAQ:AAPL', snapshot)?.price).toBe(234.5)
    expect(findWatchQuote('NYSE:UNMATCHED', snapshot)).toBeNull()
  })

  it('formats stock, large, low-price crypto, and zero values without hiding precision', () => {
    expect(formatWatchPrice(234.5, 'NASDAQ:AAPL')).toBe('234.50')
    expect(formatWatchPrice(94210.55, 'BINANCE:BTCUSDT')).toBe('94,210.55')
    expect(formatWatchPrice(0.08421, 'BINANCE:DOGEUSDT')).toBe('0.08421')
    expect(formatWatchPrice(0.00001234, 'BINANCE:PEPEUSDT')).toBe('0.00001234')
    expect(formatWatchPrice(12.3, '600519.SH')).toBe('¥12.30')
    expect(formatWatchPrice(0, 'NASDAQ:AAPL')).toBe('0.00')
    expect(formatWatchPrice(null, 'NASDAQ:AAPL')).toBe('暂无报价')
    expect(formatWatchVolume(12345678)).toBe('12,345,678')
    expect(formatWatchVolume(0)).toBe('0')
    expect(formatWatchVolume(null)).toBe('--')
  })

  it('formats timestamps and summarizes live vs snapshot breadth', () => {
    expect(formatWatchTimestamp(null)).toBe('时间未知')
    expect(formatWatchTimestamp('bad-date')).toBe('bad-date')
    expect(formatWatchTimestamp('2026-12-31T03:05:00.000Z')).toMatch(/^2026-12-31 \d{2}:\d{2}$/)

    const items = upsertWatchItem(
      upsertWatchItem([], { code: 'NASDAQ:AAPL', reason: 'r1', source: '个股诊断', changePct: -2 }),
      { code: 'BINANCE:BTCUSDT', reason: 'r2', source: '手动添加', changePct: 3 },
    )
    expect(summarizeWatchlistQuotes(items, snapshot)).toEqual({
      readyCount: 2,
      upCount: 1,
      downCount: 1,
      flatCount: 0,
      basis: 'live',
    })
    expect(summarizeWatchlistQuotes(items, null)).toEqual({
      readyCount: 0,
      upCount: 1,
      downCount: 1,
      flatCount: 0,
      basis: 'snapshot',
    })
  })
})
