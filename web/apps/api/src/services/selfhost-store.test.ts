import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSelfHostDbAdapter,
  loadSelfHostPortfolio,
  loadSelfHostSettings,
  resetSelfHostStoreForTest,
  saveSelfHostSettings,
} from './selfhost-store'

beforeEach(() => {
  resetSelfHostStoreForTest()
})

describe('selfhost-store', () => {
  it('keeps env API key fallbacks when saved settings contain empty strings', async () => {
    const env = { SELFHOST_MODE: 'true', GEMINI_API_KEY: 'env-gemini-key', TRADINGVIEW_SESSION_ID: 'env-tv-sid' }
    await saveSelfHostSettings(env, 'selfhost-local', {
      reasoning_effort: 'max',
      gemini_api_key: '',
      tradingview_session_id: '',
    })
    const loaded = await loadSelfHostSettings(env, 'selfhost-local')
    expect(loaded.reasoning_effort).toBe('max')
    expect(loaded.tool_reasoning_effort).toBe('medium')
    expect(loaded.gemini_api_key).toBe('env-gemini-key')
    expect(loaded.tradingview_session_id).toBe('env-tv-sid')

    await saveSelfHostSettings(env, 'selfhost-local', { tool_reasoning_effort: 'inherit' })
    const updated = await loadSelfHostSettings(env, 'selfhost-local')
    expect(updated.tool_reasoning_effort).toBe('inherit')
  })

  it('supports insert, update, gt select, and delete on createSelfHostDbAdapter', async () => {
    const env = { SELFHOST_MODE: 'true' }
    const db = createSelfHostDbAdapter(env, 'selfhost-local')

    const ins = await db.from('portfolio_positions').insert({
      portfolio_id: 'USER_LIVE:selfhost-local',
      code: 'NASDAQ:AAPL',
      name: 'Apple',
      shares: 10,
      cost_price: 200,
      buy_dt: '2026-01-10',
    })
    expect(ins.error).toBeNull()

    const dup = await db.from('portfolio_positions').insert({
      portfolio_id: 'USER_LIVE:selfhost-local',
      code: 'NASDAQ:AAPL',
      name: 'Apple',
      shares: 5,
      cost_price: 210,
      buy_dt: '2026-01-11',
    })
    expect(dup.error?.message).toContain('duplicate')

    const upd = await db
      .from('portfolio_positions')
      .update({ shares: 15, cost_price: 205 })
      .eq('portfolio_id', 'USER_LIVE:selfhost-local')
      .eq('code', 'NASDAQ:AAPL')
      .select('id')
    expect(upd.error).toBeNull()
    expect(upd.data).toHaveLength(1)

    const positive = await db.from('portfolio_positions').select('*').gt('shares', 0)
    expect(positive.data).toHaveLength(1)

    const portfolioSnapshot = await loadSelfHostPortfolio(env, 'selfhost-local')
    portfolioSnapshot.positions[0]!.shares = 9999
    const freshSnapshot = await loadSelfHostPortfolio(env, 'selfhost-local')
    expect(freshSnapshot.positions[0]?.shares).toBe(15)

    await db.from('portfolio_positions').delete().eq('portfolio_id', 'USER_LIVE:selfhost-local').eq('code', 'NASDAQ:AAPL')
    const afterDelete = await loadSelfHostPortfolio(env, 'selfhost-local')
    expect(afterDelete.positions).toHaveLength(0)
  })

  it('supports .in() and chained PostgREST filters for shared read tools like query_recommendations', async () => {
    const env = { SELFHOST_MODE: 'true' }
    const db = createSelfHostDbAdapter(env, 'selfhost-local')

    await db.from('portfolio_positions').insert({
      portfolio_id: 'USER_LIVE:selfhost-local',
      code: 'NVDA.US',
      name: 'NVIDIA',
      shares: 10,
      cost_price: 136,
      buy_dt: '2026-12-31',
    })
    const matched = await db.from('portfolio_positions').select('*').in('code', ['NVDA.US', 'GOOGL.US'])
    expect(matched.data).toHaveLength(1)

    const emptySignals = await db
      .from('signal_pending')
      .select('code,status')
      .in('status', ['pending', 'survived', 'confirmed'])
      .order('signal_date', { ascending: false })
      .limit(20)
    expect(emptySignals).toEqual({ data: [], error: null })
  })
})
