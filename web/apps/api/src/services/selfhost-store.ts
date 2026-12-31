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
let writeQueue: Promise<void> = Promise.resolve()

export function resetSelfHostStoreForTest(): void {
  memoryStore = { settings: {}, portfolios: {} }
  loadedPath = null
  writeQueue = Promise.resolve()
}

export function isSelfHostMode(env?: Env): boolean {
  if (env?.SELFHOST_MODE === 'false') return false
  if (env?.SELFHOST_MODE === 'true') return true
  const hasSupabase = Boolean((env?.SUPABASE_URL || env?.VITE_SUPABASE_URL) && (env?.SUPABASE_ANON_KEY || env?.VITE_SUPABASE_ANON_KEY))
  return !hasSupabase
}

function isRealNodeRuntime(): boolean {
  if (typeof process === 'undefined' || !process.versions?.node) return false
  if ('WebSocketPair' in globalThis) return false
  return true
}

async function resolveStoreFile(env?: Env): Promise<string | null> {
  if (!isRealNodeRuntime()) return null
  const path = await import('node:path')
  const dir = env?.SELFHOST_DATA_DIR?.trim() || process.env.SELFHOST_DATA_DIR?.trim() || path.resolve(process.cwd(), 'data', 'selfhost')
  return path.join(dir, 'state.json')
}

async function readStore(env?: Env): Promise<SelfHostData> {
  const file = await resolveStoreFile(env)
  if (!file) return memoryStore
  if (loadedPath === file) return memoryStore
  const fs = await import('node:fs/promises')
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf-8')
  } catch (err) {
    if ((err as { code?: string })?.code === 'ENOENT') {
      memoryStore = { settings: {}, portfolios: {} }
      loadedPath = file
      return memoryStore
    }
    throw err
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SelfHostData>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Self-host state.json root must be an object')
    }
    memoryStore = {
      settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
      portfolios: parsed.portfolios && typeof parsed.portfolios === 'object' ? parsed.portfolios : {},
    }
    loadedPath = file
    return memoryStore
  } catch (err) {
    const backup = `${file}.corrupt.${Date.now()}`
    await fs.copyFile(file, backup).catch(() => undefined)
    throw new Error(`Failed to parse ${file} (backup saved to ${backup}): ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function writeStore(env: Env | undefined, mutate: (store: SelfHostData) => void): Promise<SelfHostData> {
  let result: SelfHostData = memoryStore
  const op = writeQueue.then(async () => {
    const current = await readStore(env)
    const next: SelfHostData = structuredClone(current)
    mutate(next)
    const file = await resolveStoreFile(env)
    if (file) {
      const fs = await import('node:fs/promises')
      const path = await import('node:path')
      await fs.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp.${crypto.randomUUID()}`
      try {
        await fs.writeFile(tmp, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 })
        await fs.rename(tmp, file)
      } catch (err) {
        await fs.unlink(tmp).catch(() => undefined)
        throw err
      }
      loadedPath = file
    }
    memoryStore = next
    result = next
  })
  writeQueue = op.catch(() => undefined)
  await op
  return result
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value : ''
}

export async function loadSelfHostSettings(env: Env | undefined, userId = 'selfhost-local'): Promise<Record<string, unknown>> {
  const store = await readStore(env)
  const saved = store.settings[userId] || {}
  return {
    ...saved,
    user_id: userId,
    chat_provider: nonEmptyString(saved.chat_provider) || 'gemini',
    reasoning_effort: nonEmptyString(saved.reasoning_effort) || 'high',
    tool_reasoning_effort: nonEmptyString(saved.tool_reasoning_effort) || 'medium',
    gemini_api_key: nonEmptyString(saved.gemini_api_key) || env?.GEMINI_API_KEY || '',
    gemini_model: nonEmptyString(saved.gemini_model) || env?.GEMINI_MODEL || 'gemini-2.5-flash',
    gemini_base_url: nonEmptyString(saved.gemini_base_url) || env?.GEMINI_BASE_URL || '',
    muse_api_key: nonEmptyString(saved.muse_api_key) || env?.MUSE_API_KEY || '',
    muse_model: nonEmptyString(saved.muse_model) || env?.MUSE_MODEL || 'muse-spark-1.3',
    muse_base_url: nonEmptyString(saved.muse_base_url) || env?.MUSE_BASE_URL || '',
    tradingview_session_id: nonEmptyString(saved.tradingview_session_id) || env?.TRADINGVIEW_SESSION_ID || '',
    tradingview_session_id_sign: nonEmptyString(saved.tradingview_session_id_sign) || env?.TRADINGVIEW_SESSION_ID_SIGN || '',
  }
}

export async function saveSelfHostSettings(
  env: Env | undefined,
  userId: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await writeStore(env, (store) => {
    store.settings[userId] = { ...(store.settings[userId] || {}), ...patch, user_id: userId }
  })
  return loadSelfHostSettings(env, userId)
}

export async function loadSelfHostPortfolio(env: Env | undefined, userId = 'selfhost-local'): Promise<SelfHostPortfolio> {
  const store = await readStore(env)
  const found = store.portfolios[userId]
  return found ? structuredClone(found) : { ...EMPTY_PORTFOLIO, positions: [] }
}

export async function saveSelfHostPortfolio(
  env: Env | undefined,
  userId: string,
  portfolio: SelfHostPortfolio,
): Promise<SelfHostPortfolio> {
  const normalized: SelfHostPortfolio = {
    ...structuredClone(portfolio),
    valuation_updated_at: portfolio.valuation_updated_at || new Date().toISOString(),
  }
  await writeStore(env, (store) => {
    store.portfolios[userId] = normalized
  })
  return structuredClone(normalized)
}

function userIdFromFilter(filters: Record<string, unknown>, fallback: string): string {
  const direct = filters.user_id
  if (typeof direct === 'string' && direct) return direct
  const pid = filters.portfolio_id
  if (typeof pid === 'string' && pid.startsWith('USER_LIVE:')) return pid.slice('USER_LIVE:'.length) || fallback
  return fallback
}

function toPosition(row: Record<string, unknown>, prev?: SelfHostPosition): SelfHostPosition {
  return {
    code: String(row.code ?? prev?.code ?? ''),
    name: row.name === undefined ? (prev?.name ?? null) : (row.name == null ? null : String(row.name)),
    shares: row.shares === undefined ? (prev?.shares ?? 0) : Number(row.shares),
    cost_price: row.cost_price === undefined ? (prev?.cost_price ?? 0) : Number(row.cost_price),
    buy_dt: row.buy_dt === undefined ? (prev?.buy_dt ?? null) : (row.buy_dt == null ? null : String(row.buy_dt)),
    stop_loss: row.stop_loss === undefined ? prev?.stop_loss : (row.stop_loss == null ? null : Number(row.stop_loss)),
  }
}

function createSelectQuery(env: Env | undefined, table: string, defaultUserId: string) {
  const filters: Record<string, unknown> = {}
  const inFilters: Array<[string, readonly unknown[]]> = []
  const gts: Array<[string, number]> = []
  const query = {
    eq(col: string, val: unknown) {
      filters[col] = val
      return query
    },
    in(col: string, vals: readonly unknown[]) {
      inFilters.push([col, Array.isArray(vals) ? vals : []])
      return query
    },
    gt(col: string, val: number) {
      gts.push([col, Number(val)])
      return query
    },
    gte(..._args: unknown[]) { return query },
    lt(..._args: unknown[]) { return query },
    lte(..._args: unknown[]) { return query },
    neq(..._args: unknown[]) { return query },
    is(..._args: unknown[]) { return query },
    not(..._args: unknown[]) { return query },
    ilike(..._args: unknown[]) { return query },
    like(..._args: unknown[]) { return query },
    or(..._args: unknown[]) { return query },
    contains(..._args: unknown[]) { return query },
    range(..._args: unknown[]) { return query },
    order(..._args: unknown[]) { return query },
    limit(..._args: unknown[]) { return query },
    async single() {
      const uid = userIdFromFilter(filters, defaultUserId)
      if (table === 'user_settings') {
        return { data: await loadSelfHostSettings(env, uid), error: null }
      }
      if (table === 'portfolios') {
        const p = await loadSelfHostPortfolio(env, uid)
        return { data: { portfolio_id: `USER_LIVE:${uid}`, free_cash: p.free_cash, total_equity: p.total_equity, updated_at: p.valuation_updated_at }, error: null }
      }
      return { data: null, error: null }
    },
    async maybeSingle() {
      return query.single()
    },
    then<TResult1 = { data: unknown; error: null }, TResult2 = never>(
      resolve?: ((value: { data: unknown; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
      reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ) {
      return (async () => {
        if (table === 'portfolio_positions') {
          const p = await loadSelfHostPortfolio(env, userIdFromFilter(filters, defaultUserId))
          const rows = p.positions.filter((pos) => {
            if (typeof filters.code === 'string' && pos.code !== filters.code) return false
            if (!inFilters.every(([col, vals]) => vals.includes((pos as unknown as Record<string, unknown>)[col]))) return false
            return gts.every(([col, min]) => Number((pos as unknown as Record<string, unknown>)[col] ?? 0) > min)
          })
          return { data: rows, error: null }
        }
        return { data: [], error: null }
      })().then(resolve, reject)
    },
  }
  return query
}

function createUpdateQuery(env: Env | undefined, table: string, defaultUserId: string, patch: Record<string, unknown>) {
  const filters: Record<string, unknown> = {}
  const exec = async () => {
    const uid = userIdFromFilter(filters, defaultUserId)
    const p = await loadSelfHostPortfolio(env, uid)
    if (table === 'portfolios') {
      if (typeof patch.free_cash === 'number') p.free_cash = patch.free_cash
      if (typeof patch.total_equity === 'number' || patch.total_equity === null) p.total_equity = patch.total_equity as number | null
      if (typeof patch.updated_at === 'string') p.valuation_updated_at = patch.updated_at
      await saveSelfHostPortfolio(env, uid, p)
      return { data: [p], error: null }
    }
    if (table === 'portfolio_positions') {
      const code = String(filters.code || patch.code || '')
      const idx = p.positions.findIndex((item) => item.code === code)
      if (idx === -1) return { data: [], error: null }
      const updated = toPosition(patch, p.positions[idx])
      p.positions[idx] = updated
      await saveSelfHostPortfolio(env, uid, p)
      return { data: [{ id: updated.code, ...updated }], error: null }
    }
    return { data: [], error: null }
  }
  const chain = {
    eq(col: string, val: unknown) {
      filters[col] = val
      return chain
    },
    select(_cols?: string) {
      return exec()
    },
    then<TResult1 = { data: unknown; error: null }, TResult2 = never>(
      resolve?: ((value: { data: unknown; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
      reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ) {
      return exec().then(resolve, reject)
    },
  }
  return chain
}

function createDeleteQuery(env: Env | undefined, table: string, defaultUserId: string) {
  const filters: Record<string, unknown> = {}
  const exec = async () => {
    if (table !== 'portfolio_positions') return { data: null, error: null }
    const uid = userIdFromFilter(filters, defaultUserId)
    const code = String(filters.code || '')
    const p = await loadSelfHostPortfolio(env, uid)
    p.positions = p.positions.filter((item) => item.code !== code)
    await saveSelfHostPortfolio(env, uid, p)
    return { data: null, error: null }
  }
  const chain = {
    eq(col: string, val: unknown) {
      filters[col] = val
      return chain
    },
    then<TResult1 = { data: null; error: null }, TResult2 = never>(
      resolve?: ((value: { data: null; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
      reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ) {
      return exec().then(resolve, reject)
    },
  }
  return chain
}

/** Minimal Supabase-like table reader/writer backed by local self-host store so shared chat tools work with zero Supabase. */
export function createSelfHostDbAdapter(env: Env | undefined, userId = 'selfhost-local') {
  return {
    from(table: string) {
      return {
        select: (_columns?: string) => createSelectQuery(env, table, userId),
        async insert(payload: Record<string, unknown>) {
          if (table !== 'portfolio_positions') return { data: payload, error: null }
          const uid = userIdFromFilter(payload, userId)
          const code = String(payload.code || '')
          const p = await loadSelfHostPortfolio(env, uid)
          if (p.positions.some((item) => item.code === code)) {
            return { data: null, error: { message: 'duplicate key value violates unique constraint' } }
          }
          const created = toPosition(payload)
          p.positions.push(created)
          await saveSelfHostPortfolio(env, uid, p)
          return { data: created, error: null }
        },
        update: (patch: Record<string, unknown>) => createUpdateQuery(env, table, userId, patch),
        delete: () => createDeleteQuery(env, table, userId),
        async upsert(payload: Record<string, unknown>) {
          if (table === 'user_settings') {
            await saveSelfHostSettings(env, userIdFromFilter(payload, userId), payload)
          }
          return { data: payload, error: null }
        },
      }
    },
  }
}
