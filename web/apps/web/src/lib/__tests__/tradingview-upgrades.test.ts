import { describe, expect, it, vi } from 'vitest'
import {
  TV_MAX_BARS,
  TV_PRO_WS_URL,
  TV_SCANNER_GLOBAL,
  TV_WS_URL,
  detectTradingViewMarket,
  dropIncompleteCryptoBars,
  fetchTradingViewBars,
  fetchTradingViewFundamentals,
  fetchTradingViewOverview,
  fetchTradingViewQuotes,
  packTvMessage,
} from '@wyckoff/shared'

describe('TradingView Essential & Scanner upgrades', () => {
  it('sets TV_MAX_BARS to Essential 10,000 limit', () => {
    expect(TV_MAX_BARS).toBe(10_000)
  })

  it('routes global macro and crypto dominance tickers through global scanner and computes derived ratios', async () => {
    const mockRows = new Map<string, Array<{ s: string; d: unknown[] }>>([
      ['https://scanner.tradingview.com/america/scan', [
        { s: 'AMEX:SPY', d: ['SPY', 'S&P 500', 720, 725, 719, 723.4, 0.5, 1000, 1000] },
        { s: 'AMEX:HYG', d: ['HYG', 'High Yield', 75, 76, 74, 75.58, 0.1, 1000, 1000] },
        { s: 'AMEX:LQD', d: ['LQD', 'Inv Grade', 101, 102, 100, 101.57, 0.2, 1000, 1000] },
      ]],
      ['https://scanner.tradingview.com/crypto/scan', [
        { s: 'BINANCE:BTCUSDT', d: ['BTCUSDT', 'Bitcoin', 49000, 49500, 48800, 49200, -0.2, 1000, 1000] },
      ]],
      [TV_SCANNER_GLOBAL, [
        { s: 'TVC:US10Y', d: ['US10Y', 'US 10Y', 5.1, 5.25, 5.05, 5.2, 0.1, 0, 0] },
        { s: 'TVC:US02Y', d: ['US02Y', 'US 2Y', 4.9, 5.0, 4.85, 4.98, 0.05, 0, 0] },
        { s: 'CRYPTOCAP:BTC.D', d: ['BTC.D', 'BTC Dom', 55, 56, 54.5, 55.9, 0.3, 0, 0] },
        { s: 'BINANCE:BTCUSDT.P', d: ['BTCUSDT.P', 'BTC Perp', 49000, 49600, 48900, 49249.2, -0.1, 1000, 1000] },
      ]],
    ])
    const fetcher = vi.fn(async (url: string) => Response.json({ data: mockRows.get(url) || [] }))

    const quotes = await fetchTradingViewQuotes(['TVC:US10Y', 'CRYPTOCAP:BTC.D', 'BINANCE:BTCUSDT.P'], fetcher as never)
    expect(quotes['TVC:US10Y']?.close).toBe(5.2)
    expect(quotes['CRYPTOCAP:BTC.D']?.close).toBe(55.9)
    expect(quotes['BINANCE:BTCUSDT.P']?.market).toBe('crypto')

    const overview = await fetchTradingViewOverview(fetcher as never)
    expect(overview.benchmarks.map((b) => b.symbol)).toContain('AMEX:SPY')
    expect(overview.macro.map((b) => b.symbol)).toContain('TVC:US10Y')
    expect(overview.cryptoStructure.map((b) => b.symbol)).toContain('CRYPTOCAP:BTC.D')
    expect(overview.derived.yield_spread_10y_2y_bps).toBe(22)
    expect(overview.derived.hyg_lqd_ratio).toBeCloseTo(0.7441, 4)
    expect(overview.derived.btc_perp_basis_pct).toBeCloseTo(0.1, 3)
  })

  it('computes true debt_to_asset_ratio and operating_cash_to_revenue while keeping native debt_to_equity and FCF margin', async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body || '{}')) as { columns: string[] }
      const byCol: Record<string, unknown> = {
        description: 'Apple Inc.',
        sector: 'Electronic Technology',
        industry: 'Telecommunications Equipment',
        market_cap_basic: 3e12,
        return_on_equity: 150,
        earnings_per_share_basic_ttm: 7,
        book_value_per_share_fq: 7.71,
        price_earnings_ttm: 32,
        total_revenue_yoy_growth_ttm: 8,
        net_income_yoy_growth_ttm: 10,
        gross_margin_ttm: 46,
        net_margin_ttm: 26,
        debt_to_equity: 0.76,
        free_cash_flow_margin_ttm: 28.4,
        total_liabilities_fq: 292,
        total_assets_fq: 404,
        cash_f_operating_activities_ttm: 145,
        total_revenue_ttm: 479,
        fiscal_period_end_current: 1790726400,
        earnings_release_date: 1793655000,
        earnings_release_next_date: 1801742400,
        earnings_per_share_forecast_next_fq: 2.9,
        'relative_volume_intraday|5': 1.35,
        relative_volume_10d_calc: 1.12,
        VWAP: 225.5,
        RSI: 54.2,
        ADX: 21.3,
        ATR: 4.5,
        premarket_close: 227.1,
        premarket_change: 0.7,
        premarket_volume: 120000,
        postmarket_close: 226.4,
        postmarket_change: 0.4,
        postmarket_volume: 950000,
        'Recommend.All': 0.25,
        recommendation_mark: 1.8,
        price_target_1y: 250,
        price_target_median: 255,
      }
      return Response.json({
        data: [{ s: 'NASDAQ:AAPL', d: payload.columns.map((c) => byCol[c] ?? null) }],
      })
    })

    const data = await fetchTradingViewFundamentals('NASDAQ:AAPL', fetcher as never)
    expect(data).not.toBeNull()
    expect(data?.debt_to_equity).toBe(0.76)
    expect(data?.bps).toBe(7.71)
    expect(data?.free_cash_flow_margin_ttm).toBe(28.4)
    expect(data?.debt_to_asset_ratio).toBeCloseTo(72.28, 2)
    expect(data?.operating_cash_to_revenue).toBeCloseTo(30.27, 2)
    expect(data?.period_end).toBe('2026-09-30')
    expect(data?.announce_date).toBe('2026-11-02')
    expect(data?.earnings_release_date).toBe('2026-11-02')
    expect(data?.earnings_release_next_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(data?.relative_volume_intraday).toBe(1.35)
    expect(data?.premarket_close).toBe(227.1)
    expect(data?.recommendation_mark).toBe(1.8)
  })

  it('routes paid subscriber tokens to prodata WebSocket and retries on redirect_to_pro', async () => {
    const urls: string[] = []
    const origWs = globalThis.WebSocket
    const b64 = btoa(JSON.stringify({ plan: 'pro' })).replaceAll('+', '-').replaceAll('/', '_').replaceAll(/=+$/g, '')
    const proJwt = `hdr.${b64}.sig`

    class FakeWebSocket {
      private listeners = new Map<string, Array<(ev?: unknown) => void>>()
      constructor(public url: string) {
        urls.push(url)
        queueMicrotask(() => this.emit('open'))
      }
      addEventListener(type: string, fn: (ev?: unknown) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) || []), fn])
      }
      send(raw: string) {
        if (!raw.includes('create_series')) return
        queueMicrotask(() => {
          if (this.url === TV_WS_URL) {
            this.emit('message', { data: packTvMessage(JSON.stringify({ m: 'redirect_to_pro', p: [] })) })
            return
          }
          this.emit('message', {
            data: packTvMessage(JSON.stringify({ m: 'timescale_update', p: ['cs', { sds_1: { s: [{ v: [1735603200, 100, 102, 99, 101, 500] }] } }] })),
          })
          this.emit('message', { data: packTvMessage(JSON.stringify({ m: 'series_completed', p: [] })) })
        })
      }
      close() {
        this.emit('close')
      }
      private emit(type: string, ev?: unknown) {
        for (const fn of this.listeners.get(type) || []) fn(ev)
      }
    }

    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    try {
      const bars = await fetchTradingViewBars({
        symbol: 'NASDAQ:AAPL',
        interval: '60m',
        bars: 10000,
        session: 'extended',
        auth: { authToken: proJwt },
      })
      expect(bars).toHaveLength(1)
      expect(urls).toEqual([TV_PRO_WS_URL])

      urls.length = 0
      const redirected = await fetchTradingViewBars({
        symbol: 'NASDAQ:AAPL',
        interval: '1D',
        bars: 20,
        auth: { authToken: 'opaque_token' },
      })
      expect(redirected).toHaveLength(1)
      expect(urls).toEqual([TV_WS_URL, TV_PRO_WS_URL])
    } finally {
      globalThis.WebSocket = origWs
    }
  })

  it('drops incomplete 24/7 crypto bars across intervals without touching US equities', () => {
    const now = Date.parse('2027-01-01T09:20:00Z')
    const daily = [
      { date: '2026-12-30' },
      { date: '2026-12-31' },
      { date: '2027-01-01' },
    ]
    for (const sym of ['BTCUSDT', 'BINANCE:BTCUSDT', 'OKX:ETHUSDT', 'BINANCE:BTCUSDT.P', 'COINBASE:BTCUSD']) {
      expect(detectTradingViewMarket(sym)).toBe('crypto')
      const res = dropIncompleteCryptoBars(sym, daily, '1D', now)
      expect(res.bars.map((b) => b.date)).toEqual(['2026-12-30', '2026-12-31'])
      expect(res.excludedDates).toEqual(['2027-01-01'])
    }

    // Exact rollover boundary keeps the just-closed bar and drops the newly opened bar.
    expect(dropIncompleteCryptoBars('BTCUSDT', daily, '1D', Date.parse('2027-01-01T00:00:00Z'))).toEqual({
      bars: [{ date: '2026-12-30' }, { date: '2026-12-31' }],
      excludedDates: ['2027-01-01'],
    })

    // Weekly, monthly, and intraday bars.
    expect(dropIncompleteCryptoBars('BINANCE:BTCUSDT', [{ date: '2026-12-21' }, { date: '2026-12-28' }], '1W', now)).toEqual({
      bars: [{ date: '2026-12-21' }],
      excludedDates: ['2026-12-28'],
    })
    expect(dropIncompleteCryptoBars('BINANCE:BTCUSDT', [{ date: '2026-12-01' }, { date: '2027-01-01' }], '1M', now)).toEqual({
      bars: [{ date: '2026-12-01' }],
      excludedDates: ['2027-01-01'],
    })
    expect(dropIncompleteCryptoBars('BINANCE:BTCUSDT', [
      { date: '2027-01-01 04:00:00' },
      { date: '2027-01-01 08:00:00' },
    ], '4h', now)).toEqual({
      bars: [{ date: '2027-01-01 04:00:00' }],
      excludedDates: ['2027-01-01 08:00:00'],
    })
    expect(dropIncompleteCryptoBars('BINANCE:BTCUSDT', [
      { date: '2027-01-01 09:00:00' },
      { date: '2027-01-01 09:15:00' },
    ], '15m', now)).toEqual({
      bars: [{ date: '2027-01-01 09:00:00' }],
      excludedDates: ['2027-01-01 09:15:00'],
    })

    // US equities, brand-new single-bar listings, and unparseable dates are preserved.
    expect(dropIncompleteCryptoBars('NASDAQ:GOOGL', daily, '1D', now)).toEqual({ bars: daily, excludedDates: [] })
    expect(dropIncompleteCryptoBars('BTCUSDT', [{ date: '2027-01-01' }], '1D', now)).toEqual({
      bars: [{ date: '2027-01-01' }],
      excludedDates: [],
    })
    expect(dropIncompleteCryptoBars('BTCUSDT', [{ date: '2026-12-31' }, { date: 'bad-date' }], '1D', now)).toEqual({
      bars: [{ date: '2026-12-31' }, { date: 'bad-date' }],
      excludedDates: [],
    })
  })
})
