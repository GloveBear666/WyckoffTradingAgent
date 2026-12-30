import { describe, expect, it } from 'vitest'
import { arrayToCSV, buildEnhancedRows, exportSymbolFromStock, parseExportSymbols, parseTradingViewToRows } from '../export-data'

describe('export-data (US & Crypto via TradingView)', () => {
  it('maps search hits to TradingView export symbols and rejects A-shares/HK', () => {
    expect(exportSymbolFromStock({ symbol: 'NASDAQ:AAPL', analysisCode: 'NASDAQ:AAPL' })).toBe('NASDAQ:AAPL')
    expect(exportSymbolFromStock({ analysisCode: 'BTCUSDT' })).toBe('BINANCE:BTCUSDT')
    expect(exportSymbolFromStock({ symbol: '603296.SH', analysisCode: '603296' })).toBe('')
    expect(exportSymbolFromStock({ symbol: '00700.HK', analysisCode: '00700.HK' })).toBe('')
    expect(exportSymbolFromStock(null)).toBe('')
  })

  it('normalizes mixed US/Crypto batch symbols and drops A-share/HK tokens', () => {
    expect(parseExportSymbols('601318; AAPL; NASDAQ:NVDA BTC-USD 00700.HK AAPL')).toEqual([
      'NASDAQ:AAPL',
      'NASDAQ:NVDA',
      'COINBASE:BTCUSD',
    ])
  })

  it('parses columnar table payloads into export rows', () => {
    const rows = parseTradingViewToRows({
      data: {
        'NASDAQ:AAPL': {
          timestamp: [1779033600000],
          open: [210],
          high: [215],
          low: [208],
          close: [213.5],
          volume: [1000000],
        },
      },
    })

    expect(rows).toEqual([
      { date: '2026-05-18', open: 210, high: 215, low: 208, close: 213.5, volume: 1000000 },
    ])
  })

  it('builds enhanced OHLCV rows and escaped CSV', () => {
    const enhanced = buildEnhancedRows([{ date: '2026-05-18', open: 210, high: 215, low: 208, close: 213.5, volume: 1000, amount: 213500, sector: 'Tech,AI' }])

    expect(enhanced[0]).toMatchObject({
      Date: '2026-05-18',
      Open: 210,
      AvgPrice: 213.5,
      Sector: 'Tech,AI',
    })
    expect(arrayToCSV(enhanced)).toContain('"Tech,AI"')
  })
})
