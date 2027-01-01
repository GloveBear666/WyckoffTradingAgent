import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { requestId } from 'hono/request-id'
import { secureHeaders } from 'hono/secure-headers'
import type { AgentRunMessage } from './services/agent-run'
import { logUnhandledWorkerError } from './services/request-observability'

export type Env = {
  SELFHOST_MODE?: string
  SELFHOST_AUTH_TOKEN?: string
  SELFHOST_DATA_DIR?: string
  ALLOWED_ORIGINS?: string
  ALLOWED_CUSTOM_MODEL_ORIGINS?: string
  TRADINGVIEW_SESSION_ID?: string
  TRADINGVIEW_SESSION_ID_SIGN?: string
  TRADINGVIEW_AUTH_TOKEN?: string
  TRADINGVIEW_WEBHOOK_SECRET?: string
  GEMINI_API_KEY?: string
  GEMINI_MODEL?: string
  GEMINI_BASE_URL?: string
  MUSE_API_KEY?: string
  MUSE_MODEL?: string
  MUSE_BASE_URL?: string
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
  SUPABASE_SERVICE_ROLE_KEY?: string
  VITE_SUPABASE_URL?: string
  VITE_SUPABASE_ANON_KEY?: string
  CHAT_DAILY_LIMIT_PER_USER?: string
  CHAT_MIN_INTERVAL_MS?: string
  CHAT_TOOL_APPROVAL_SECRET?: string
  UPSTASH_REDIS_REST_URL?: string
  UPSTASH_REDIS_REST_TOKEN?: string
  AGENT_SANDBOX_ENABLED?: string
  AGENT_SANDBOX_TIMEOUT_MS?: string
  AGENT_RUN_TTL_SECONDS?: string
  AGENT_RUN_DAILY_LIMIT_PER_USER?: string
  AGENT_RUN_DAILY_CPU_LIMIT_MS?: string
  AGENT_RUN_MIN_INTERVAL_MS?: string
  AGENT_RUN_QUEUE?: Queue<AgentRunMessage>
  AGENT_RUN_NOTIFIER?: DurableObjectNamespace
  REMOTE_RELAY?: DurableObjectNamespace
  SANDBOX_BRIDGE_URL?: string
  SANDBOX_BRIDGE_SECRET?: string
}

export type RuntimeReadinessCheck = (env: Env) => string[]

const SELFHOST_LOCAL_ORIGINS = [
  'http://localhost:8787',
  'http://127.0.0.1:8787',
]

const DEV_VITE_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:5175',
]

function parseAllowedOrigins(raw?: string): Set<string> {
  const out = new Set<string>()
  for (const item of String(raw || '').split(',')) {
    const trimmed = item.trim().replace(/\/+$/, '')
    if (!trimmed) continue
    try {
      out.add(new URL(trimmed).origin)
    } catch {
      // Ignore malformed origin entries.
    }
  }
  return out
}

export function isAllowedCorsOrigin(origin: string, configuredOrigins?: string): boolean {
  if (SELFHOST_LOCAL_ORIGINS.includes(origin)) return true
  const isProd = typeof process !== 'undefined' && process.env?.NODE_ENV === 'production'
  if (!isProd && DEV_VITE_ORIGINS.includes(origin)) return true
  const extra = parseAllowedOrigins(configuredOrigins)
  return extra.has(origin)
}

export function createApiApp(readinessCheck: RuntimeReadinessCheck = () => []) {
  const app = new Hono<{ Bindings: Env }>()

  app.use('*', requestId({ limitLength: 128 }))
  app.use('*', secureHeaders())
  app.use('*', cors({
    origin: (origin, c) => (origin && isAllowedCorsOrigin(origin, c.env?.ALLOWED_ORIGINS) ? origin : null),
    credentials: true,
  }))
  app.use('/api/*', bodyLimit({
    maxSize: 4 * 1024 * 1024,
    onError: (c) => c.json({ error: 'Request body is too large', requestId: c.get('requestId') }, 413),
  }))

  app.onError((error, c) => {
    logUnhandledWorkerError(error, c)
    return c.json({ error: 'Internal Server Error', requestId: c.get('requestId') }, 500)
  })
  app.notFound((c) => c.json({ error: 'Not Found', requestId: c.get('requestId') }, 404))
  app.get('/api/health', (c) => {
    const missing = readinessCheck(c.env)
    return missing.length === 0
      ? c.json({ status: 'ok' })
      : c.json({ status: 'unhealthy', missing }, 503)
  })
  return app
}
