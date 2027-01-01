import { describe, expect, it } from 'vitest'
import {
  buildLocalAttributionReport,
  buildSignalRecord,
  deriveSignalCaptureFromAnalysis,
  evaluateSignalWithBars,
  type SignalRecord,
  type TradingViewBar,
} from '@wyckoff/shared'

function makeDailyBars(startDay: number, closes: number[]): TradingViewBar[] {
  return closes.map((close, idx) => {
    const day = String(startDay + idx).padStart(2, '0')
    const date = `2026-06-${day}`
    return {
      timestamp: Date.parse(`${date}T00:00:00Z`),
      date,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: 1000,
    }
  })
}

describe('signal-ledger', () => {
  it('normalizes US/crypto signals and rejects China A-shares', () => {
    const us = buildSignalRecord({ code: 'AAPL', signal_type: 'Spring!', signal_score: 78, initial_price: 200, signal_date: '2026-06-01' })
    expect(us.code).toBe('NASDAQ:AAPL')
    expect(us.market).toBe('us')
    expect(us.signal_type).toBe('spring')
    expect(us.direction).toBe('bullish')
    expect(us.signal_score).toBe(0.78)
    expect(us.recommend_date).toBe(20260601)

    const utad = buildSignalRecord({ code: 'BTCUSDT', signal_type: 'utad', signal_date: '2026-06-01' })
    expect(utad.code).toBe('BINANCE:BTCUSDT')
    expect(utad.market).toBe('crypto')
    expect(utad.direction).toBe('bearish')

    expect(() => buildSignalRecord({ code: '600519', signal_type: 'spring' })).toThrow('不支持')
  })

  it('evaluates forward outcomes, MFE/MAE, and sticky lifecycle transitions', () => {
    const rec = buildSignalRecord({ code: 'AAPL', signal_type: 'spring', signal_date: '2026-06-01', initial_price: 100 })
    // 6 forward bars after 2026-06-01: day1 +2, day2 +6 (confirms), day3 +4, day4 +3, day5 +8, day6 +7
    const bars = makeDailyBars(1, [100, 102, 106, 104, 103, 108, 107])
    const evaluated = evaluateSignalWithBars(rec, bars, '2026-06-10T00:00:00Z')
    expect(evaluated.status).toBe('confirmed')
    expect(evaluated.days_elapsed).toBe(6)
    expect(evaluated.outcomes['1']).toBe(2)
    expect(evaluated.outcomes['3']).toBe(4)
    expect(evaluated.outcomes['5']).toBe(8)
    expect(evaluated.outcomes['10']).toBeNull()
    expect(evaluated.mfe_pct).toBeCloseTo(9.08, 1)
    expect(evaluated.mae_pct).toBeCloseTo(0.98, 1)

    // Subsequent pullback still updates current_price/change_pct without reverting confirmed status
    const laterBars = makeDailyBars(1, [100, 102, 106, 104, 103, 108, 95])
    const reEvaluated = evaluateSignalWithBars(evaluated, laterBars, '2026-06-11T00:00:00Z')
    expect(reEvaluated.status).toBe('confirmed')
    expect(reEvaluated.change_pct).toBe(-5)
  })

  it('flags bearish signals using flipped adverse/directional thresholds', () => {
    const rec = buildSignalRecord({ code: 'NVDA', signal_type: 'utad', signal_date: '2026-06-01', initial_price: 100 })
    const invalidated = evaluateSignalWithBars(rec, makeDailyBars(1, [100, 109]), '2026-06-02T00:00:00Z')
    expect(invalidated.status).toBe('expired')

    const confirmed = evaluateSignalWithBars(rec, makeDailyBars(1, [100, 94]), '2026-06-02T00:00:00Z')
    expect(confirmed.status).toBe('confirmed')
  })

  it('guards attribution recommendations when samples are insufficient and flags noisy signals once matured', () => {
    const now = new Date('2026-06-20T00:00:00Z')
    const few: SignalRecord[] = [
      { ...buildSignalRecord({ code: 'AAPL', signal_type: 'spring', signal_date: '2026-06-10', initial_price: 100 }), outcomes: { '1': -2, '3': -3, '5': -4, '10': null, '20': null } },
    ]
    const emptyReport = buildLocalAttributionReport(few, { now })
    expect((emptyReport.shadow_diff_stats_json.policy_governor as { status: string }).status).toBe('insufficient_sample')
    expect(emptyReport.recommendations_json).toEqual([])

    const noisy: SignalRecord[] = Array.from({ length: 5 }, (_, i) => ({
      ...buildSignalRecord({ code: 'AAPL', signal_type: 'evr', signal_date: `2026-06-0${i + 1}`, initial_price: 100 }),
      outcomes: { '1': -1, '3': -2, '5': -3 - i * 0.2, '10': null, '20': null },
      mae_pct: -5,
    }))
    const report = buildLocalAttributionReport(noisy, { now })
    expect(report.market).toBe('us_crypto')
    expect(report.recommendations_json).toHaveLength(1)
    expect(report.recommendations_json[0]?.action).toBe('downweight')
    expect(report.recommendations_json[0]?.target).toBe('evr')
  })

  it('derives non-recommended observation capture from analyze_stock results', () => {
    const capture = deriveSignalCaptureFromAnalysis({
      code: 'AAPL',
      name: 'Apple',
      phase: 'Phase C 吸筹',
      confidence: 80,
      support: '190',
      resistance: '210',
      action: '观察回踩',
      summary: '放量下探后收回',
      latestDate: '2026-06-10',
      latestClose: 198.5,
      events: [{ date: '2026-06-09', term: 'Spring', reason: '假跌破收回' }],
    })
    expect(capture).not.toBeNull()
    expect(capture?.signal_type).toBe('spring')
    expect(capture?.is_ai_recommended).toBe(false)
    expect(capture?.initial_price).toBe(198.5)
    expect(capture?.source).toBe('analyze_stock')
  })
})
