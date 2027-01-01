import { createMiddleware } from 'hono/factory'
import { createClient } from '@supabase/supabase-js'
import type { Env } from '../app'
import { createSelfHostDbAdapter, isSelfHostMode } from '../services/selfhost-store'

export type AuthContext = {
  userId: string
  accessToken: string
}

export function constantTimeEquals(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const left = enc.encode(a)
  const right = enc.encode(b)
  if (left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0)
  }
  return diff === 0
}

export function createUserSupabase(env: Env, accessToken: string) {
  if (isSelfHostMode(env)) {
    return createSelfHostDbAdapter(env, 'selfhost-local') as unknown as ReturnType<typeof createClient>
  }
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  const key = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) throw new Error('Supabase env is missing')
  return createClient(url, key, { global: { headers: { Authorization: `Bearer ${accessToken}` } } })
}

export function createAdminSupabase(env: Env) {
  if (isSelfHostMode(env)) {
    return createSelfHostDbAdapter(env, 'selfhost-local') as unknown as ReturnType<typeof createClient>
  }
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Supabase admin env is missing')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export function verifySelfHostToken(env: Env, suppliedToken: string): boolean {
  const required = env.SELFHOST_AUTH_TOKEN?.trim()
  if (!required) return true
  const clean = suppliedToken.trim()
  return Boolean(clean) && constantTimeEquals(clean, required)
}

export async function resolveUserId(env: Env, accessToken: string): Promise<string | null> {
  if (isSelfHostMode(env)) {
    const required = env.SELFHOST_AUTH_TOKEN?.trim()
    if (!required) return 'selfhost-local'
    return constantTimeEquals(accessToken.trim(), required) ? 'selfhost-local' : null
  }
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY
  if (!url || !anonKey) throw new Error('Supabase env is missing')
  const supabase = createClient(url, anonKey)
  const { data, error } = await supabase.auth.getUser(accessToken)
  return error || !data.user ? null : data.user.id
}

export const authMiddleware = createMiddleware<{
  Bindings: Env
  Variables: { auth: AuthContext }
}>(async (c, next) => {
  if (isSelfHostMode(c.env)) {
    const required = c.env.SELFHOST_AUTH_TOKEN?.trim()
    if (!required) {
      c.set('auth', { userId: 'selfhost-local', accessToken: 'selfhost-local' })
      await next()
      return
    }
    const authHeader = c.req.header('Authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    if (!token || !constantTimeEquals(token, required)) {
      return c.json({ error: 'Unauthorized' }, 401)
    }
    c.set('auth', { userId: 'selfhost-local', accessToken: token })
    await next()
    return
  }

  const authHeader = c.req.header('Authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const token = authHeader.slice(7)
  let userId: string | null
  try {
    userId = await resolveUserId(c.env, token)
  } catch {
    return c.json({ error: 'Supabase env is missing' }, 500)
  }
  if (!userId) return c.json({ error: 'Invalid token' }, 401)

  c.set('auth', { userId, accessToken: token })
  await next()
})
