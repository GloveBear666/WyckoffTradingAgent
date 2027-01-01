import { beforeEach, describe, expect, it } from 'vitest'
import { createSelfHostApp } from '../selfhost'
import { createSelfHostDbAdapter, resetSelfHostStoreForTest } from '../services/selfhost-store'

beforeEach(() => {
  resetSelfHostStoreForTest()
})

describe('signals routes & TradingView webhook', () => {
  const app = createSelfHostApp()

  it('refuses webhook when secret is not configured and rejects bad secret', async () => {
    const unconfigured = await app.request('/api/signals/webhook/tradingview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticker: 'AAPL', signal: 'spring', price: 200 }),
    }, { SELFHOST_MODE: 'true' })
    expect(unconfigured.status).toBe(503)

    const wrong = await app.request('/api/signals/webhook/tradingview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: 'nope', ticker: 'AAPL', signal: 'spring', price: 200 }),
    }, { SELFHOST_MODE: 'true', TRADINGVIEW_WEBHOOK_SECRET: 'expected-secret' })
    expect(wrong.status).toBe(401)
  })

  it('ingests, dedupes, filters, deletes signals and rebuilds attribution reports', async () => {
    const env = { SELFHOST_MODE: 'true', TRADINGVIEW_WEBHOOK_SECRET: 'top-secret' }

    const created = await app.request('/api/signals/webhook/tradingview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: 'top-secret',
        exchange: 'NYSE',
        ticker: 'JPM',
        signal: 'Spring',
        close: 215.5,
        date: '2026-06-10',
        score: 72,
      }),
    }, env)
    expect(created.status).toBe(201)
    const createdJson = await created.json() as { created: boolean; signal: { id: string; code: string } }
    expect(createdJson.created).toBe(true)
    expect(createdJson.signal.code).toBe('NYSE:JPM')

    const dup = await app.request('/api/signals/webhook/tradingview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'top-secret' },
      body: JSON.stringify({ exchange: 'NYSE', ticker: 'JPM', signal: 'Spring', close: 216, date: '2026-06-10' }),
    }, env)
    expect(dup.status).toBe(200)
    const dupJson = await dup.json() as { created: boolean; dedupe_reason: string }
    expect(dupJson.created).toBe(false)
    expect(dupJson.dedupe_reason).toBe('same_day_duplicate')

    const cnRejected = await app.request('/api/signals/webhook/tradingview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'top-secret' },
      body: JSON.stringify({ ticker: '600519', signal: 'spring', close: 1500 }),
    }, env)
    expect(cnRejected.status).toBe(400)

    const listed = await app.request('/api/signals?market=us', {}, env)
    expect(listed.status).toBe(200)
    const listedJson = await listed.json() as { webhook_configured: boolean; signals: Array<{ code: string }>; tracking_rows: Array<{ code: string }> }
    expect(listedJson.webhook_configured).toBe(true)
    expect(listedJson.signals.map((s) => s.code)).toEqual(['NYSE:JPM'])
    expect(listedJson.tracking_rows.map((s) => s.code)).toEqual(['NYSE:JPM'])

    const rebuilt = await app.request('/api/signals/attribution/rebuild', { method: 'POST' }, env)
    expect(rebuilt.status).toBe(200)
    const attrResp = await app.request('/api/signals/attribution', {}, env)
    expect(attrResp.status).toBe(200)
    const attrJson = await attrResp.json() as { signal_count: number; latest: { market: string } }
    expect(attrJson.signal_count).toBe(1)
    expect(attrJson.latest.market).toBe('us_crypto')

    // Verify self-host DB adapter surfaces the same records for chat tools.
    const db = createSelfHostDbAdapter(env, 'selfhost-local')
    const recRows = await db.from('recommendation_tracking').select('*').order('recommend_date', { ascending: false }).limit(10)
    expect((recRows.data as Array<{ code: string }>).map((r) => r.code)).toEqual(['NYSE:JPM'])
    const pendingRows = await db.from('signal_pending').select('*').in('status', ['pending', 'survived', 'confirmed']).limit(10)
    expect((pendingRows.data as Array<{ code: string }>).map((r) => r.code)).toEqual(['NYSE:JPM'])
    const reports = await db.from('strategy_attribution_reports').select('*').order('report_date', { ascending: false }).limit(1)
    expect((reports.data as Array<{ market: string }>)[0]?.market).toBe('us_crypto')

    const deleted = await app.request(`/api/signals/${createdJson.signal.id}`, { method: 'DELETE' }, env)
    expect(deleted.status).toBe(200)
    const afterDelete = await app.request('/api/signals', {}, env)
    expect(((await afterDelete.json()) as { signals: unknown[] }).signals).toHaveLength(0)
  })
})
