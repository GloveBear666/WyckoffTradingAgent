/**
 * Minimal local persistence for self-host mode (no Supabase SaaS required).
 * Stores settings and portfolio atomically in JSON under SELFHOST_DATA_DIR (or in memory on Workers).
 */

import type { Env } from '../app'

export interface SelfHostPosition {
  code: string
  name: string | null
  shares: number
  cost_price: number
  buy_dt: string | null
  stop_loss?: number | null
}

export interface SelfHostPortfolio {
  free_cash: number
  total_equity: number | null
  valuation_updated_at: string | null
  positions: SelfHostPosition[]
}

export interface SelfHostData {
  settings: Record<string, Record<string, unknown>>
  portfolios: Record<string, SelfHostPortfolio>
}

const EMPTY_PORTFOLIO: SelfHostPortfolio = {
  free_cash: 0,
  total_equity: null,
  valuation_updated_at: null,
  positions: [],
}

let memoryStore: SelfHostData = { settings: {}, portfolios: {} }
let loadedPath: string | null = null

export function isSelfHostMode(env?: Env): boolean {
  if (env?.SELFHOST_MODE === 'false') return false
  if (env?.SELFHOST_MODE === 'true') return true
  const hasSupabase = Boolean((env?.SUPABASE_URL || env?.VITE_SUPABASE_URL) && (env?.SUPABASE_ANON_KEY || env?.VITE_SUPABASE_ANON_KEY))
  return !hasSupabase
}

async function resolveStoreFile(env?: Env): Promise<string | null> {
  if (typeof process === 'undefined' || !process.versions?.node) return null
  const path = await import('node:path')
  const dir = env?.SELFHOST_DATA_DIR?.trim() || process.env.SELFHOST_DATA_DIR?.trim() || path.resolve(process.cwd(), 'data', 'selfhost')
  return path.join(dir, 'state.json')
}

async function readStore(env?: Env): Promise<SelfHostData> {
  const file = await resolveStoreFile(env)
  if (!file) return memoryStore
  if (loadedPath === file) return memoryStore
  try {
    const fs = await import('node:fs/promises')
    const raw = await fs.readFile(file, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<SelfHostData>
    memoryStore = {
      settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
      portfolios: parsed.portfolios && typeof parsed.portfolios === 'object' ? parsed.portfolios : {},
    }
  } catch {
    memoryStore = { settings: {}, portfolios: {} }
  }
  loadedPath = file
  return memoryStore
}

async function writeStore(env: Env | undefined, data: SelfHostData): Promise<void> {
  memoryStore = data
  const file = await resolveStoreFile(env)
  if (!file) return
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp.${Date.now()}`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 })
  await fs.rename(tmp, file)
  loadedPath = file
}

export async function loadSelfHostSettings(env: Env | undefined, userId = 'selfhost-local'): Promise<Record<string, unknown>> {
  const store = await readStore(env)
  const saved = store.settings[userId] || {}
  return {
    user_id: userId,
    chat_provider: saved.chat_provider || 'gemini',
    reasoning_effort: saved.reasoning_effort || 'high',
    gemini_api_key: saved.gemini_api_key || env?.GEMINI_API_KEY || '',
    gemini_model: saved.gemini_model || env?.GEMINI_MODEL || 'gemini-2.5-flash',
    gemini_base_url: saved.gemini_base_url || env?.GEMINI_BASE_URL || '',
    muse_api_key: saved.muse_api_key || env?.MUSE_API_KEY || '',
    muse_model: saved.muse_model || env?.MUSE_MODEL || 'muse-spark-1.3',
    muse_base_url: saved.muse_base_url || env?.MUSE_BASE_URL || '',
    tradingview_session_id: saved.tradingview_session_id || env?.TRADINGVIEW_SESSION_ID || '',
    tradingview_session_id_sign: saved.tradingview_session_id_sign || env?.TRADINGVIEW_SESSION_ID_SIGN || '',
    ...saved,
  }
}

export async function saveSelfHostSettings(
  env: Env | undefined,
  userId: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const store = await readStore(env)
  const next = { ...(store.settings[userId] || {}), ...patch, user_id: userId }
  store.settings[userId] = next
  await writeStore(env, store)
  return loadSelfHostSettings(env, userId)
}

export async function loadSelfHostPortfolio(env: Env | undefined, userId = 'selfhost-local'): Promise<SelfHostPortfolio> {
  const store = await readStore(env)
  return store.portfolios[userId] || { ...EMPTY_PORTFOLIO, positions: [] }
}

export async function saveSelfHostPortfolio(
  env: Env | undefined,
  userId: string,
  portfolio: SelfHostPortfolio,
): Promise<SelfHostPortfolio> {
  const store = await readStore(env)
  store.portfolios[userId] = {
    ...portfolio,
    valuation_updated_at: portfolio.valuation_updated_at || new Date().toISOString(),
  }
  await writeStore(env, store)
  return store.portfolios[userId]
}

/** Minimal Supabase-like table reader/writer backed by local self-host store so shared chat tools work with zero Supabase. */
export function createSelfHostDbAdapter(env: Env | undefined, userId = 'selfhost-local') {
  return {
    from(table: string) {
      let filterUserId = userId
      return {
        select(_columns?: string) {
          const query = {
            eq(col: string, val: unknown) {
              if (col === 'user_id' && typeof val === 'string') filterUserId = val
              return query
            },
            order() { return query },
            limit() { return query },
            async single() {
              if (table === 'user_settings') {
                return { data: await loadSelfHostSettings(env, filterUserId), error: null }
              }
              if (table === 'portfolios') {
                const p = await loadSelfHostPortfolio(env, filterUserId)
                return { data: { portfolio_id: `USER_LIVE:${filterUserId}`, free_cash: p.free_cash, total_equity: p.total_equity, updated_at: p.valuation_updated_at }, error: null }
              }
              return { data: null, error: null }
            },
            async maybeSingle() {
              return query.single()
            },
            then(resolve: (value: { data: unknown; error: null }) => void) {
              void (async () => {
                if (table === 'portfolio_positions') {
                  const p = await loadSelfHostPortfolio(env, filterUserId)
                  resolve({ data: p.positions, error: null })
                  return
                }
                resolve({ data: [], error: null })
              })()
            },
          }
          return query
        },
        async upsert(payload: Record<string, unknown>) {
          if (table === 'user_settings') {
            await saveSelfHostSettings(env, filterUserId, payload)
          }
          return { data: payload, error: null }
        },
      }
    },
  }
}
