/**
 * Standalone Node.js self-host entrypoint for Wyckoff Web + API (zero Cloudflare/Supabase/Vercel/Upstash required).
 * Serves:
 *   - /api/* (Hono app: chat, settings, portfolio, market/TradingView, shadow-ledger, llm-proxy)
 *   - Built React SPA static files from WEB_DIST_DIR with path-traversal protection and SPA fallback.
 */

import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  ALLOWED_PROXY_TARGET_ORIGINS,
  isSafeProviderBaseUrl,
  normalizeGeminiStream,
} from '@wyckoff/shared'
import { createApiApp, type Env } from './app'
import { verifySelfHostToken } from './middleware/auth'
import { chatRoutes } from './routes/chat'
import { marketRoutes } from './routes/market'
import { portfolioRoutes } from './routes/portfolio'
import { settingsRoutes } from './routes/settings'
import { shadowLedgerRoutes } from './routes/shadow-ledger'
import { signalsRoutes } from './routes/signals'
import { missingWorkerRuntimeSecrets } from './services/runtime-readiness'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_WEB_DIST = path.resolve(__dirname, '../../web/dist')

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

const FORWARD_PROXY_HEADERS = new Set([
  'authorization',
  'content-type',
  'accept',
  'x-api-key',
  'anthropic-version',
])
const ALLOWED_PROXY_SET = new Set<string>(ALLOWED_PROXY_TARGET_ORIGINS)

function buildEnvFromProcess(): Env {
  return {
    SELFHOST_MODE: process.env.SELFHOST_MODE || 'true',
    SELFHOST_AUTH_TOKEN: process.env.SELFHOST_AUTH_TOKEN,
    SELFHOST_DATA_DIR: process.env.SELFHOST_DATA_DIR,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
    ALLOWED_CUSTOM_MODEL_ORIGINS: process.env.ALLOWED_CUSTOM_MODEL_ORIGINS,
    TRADINGVIEW_SESSION_ID: process.env.TRADINGVIEW_SESSION_ID,
    TRADINGVIEW_SESSION_ID_SIGN: process.env.TRADINGVIEW_SESSION_ID_SIGN,
    TRADINGVIEW_AUTH_TOKEN: process.env.TRADINGVIEW_AUTH_TOKEN,
    TRADINGVIEW_WEBHOOK_SECRET: process.env.TRADINGVIEW_WEBHOOK_SECRET,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
    GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
    MUSE_API_KEY: process.env.MUSE_API_KEY || process.env.META_API_KEY,
    MUSE_MODEL: process.env.MUSE_MODEL,
    MUSE_BASE_URL: process.env.MUSE_BASE_URL,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    CHAT_TOOL_APPROVAL_SECRET: process.env.CHAT_TOOL_APPROVAL_SECRET,
    CHAT_DAILY_LIMIT_PER_USER: process.env.CHAT_DAILY_LIMIT_PER_USER,
    CHAT_MIN_INTERVAL_MS: process.env.CHAT_MIN_INTERVAL_MS,
  }
}

function resolveProxyTarget(raw: string, extraAllowed?: string): URL | null {
  try {
    const url = new URL(raw)
    if (!isSafeProviderBaseUrl(url.href, extraAllowed)) return null
    if (ALLOWED_PROXY_SET.has(url.origin)) return url
    const extra = String(extraAllowed || '').split(',').map((s) => s.trim()).filter(Boolean)
    if (extra.some((item) => { try { return new URL(item).origin === url.origin } catch { return false } })) {
      return url
    }
    return null
  } catch {
    return null
  }
}

const ALLOWED_PROXY_METHODS = new Set(['GET', 'POST', 'OPTIONS'])
const STRIPPED_UPSTREAM_HEADERS = new Set([
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'set-cookie',
])

export function createSelfHostApp() {
  const app = createApiApp(missingWorkerRuntimeSecrets)
  app.route('/api/chat', chatRoutes)
  app.route('/api/market', marketRoutes)
  app.route('/api/portfolio', portfolioRoutes)
  app.route('/api/settings', settingsRoutes)
  app.route('/api/shadow-ledger', shadowLedgerRoutes)
  app.route('/api/signals', signalsRoutes)

  app.all('/api/llm-proxy/*', async (c) => {
    if (!ALLOWED_PROXY_METHODS.has(c.req.method)) {
      return c.json({ error: 'Method is not allowed' }, 405)
    }
    if (c.req.method !== 'OPTIONS' && c.env.SELFHOST_AUTH_TOKEN?.trim()) {
      const headerToken = c.req.header('X-Selfhost-Token') || ''
      const authHeader = c.req.header('Authorization') || ''
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
      if (!verifySelfHostToken(c.env, headerToken || bearer)) {
        return c.json({ error: 'Unauthorized' }, 401)
      }
    }
    const targetRaw = c.req.header('X-Target-URL') || ''
    const target = resolveProxyTarget(targetRaw, c.env.ALLOWED_CUSTOM_MODEL_ORIGINS)
    if (!target) return c.json({ error: 'X-Target-URL is not allowed' }, 403)
    const incoming = new URL(c.req.url)
    const proxyPath = incoming.pathname.replace(/^\/api\/llm-proxy/, '')
    const dest = `${target.href.replace(/\/$/, '')}${proxyPath}${incoming.search}`
    const headers = new Headers()
    c.req.raw.headers.forEach((value, key) => {
      if (FORWARD_PROXY_HEADERS.has(key.toLowerCase())) headers.set(key, value)
    })
    headers.set('user-agent', 'wyckoff-selfhost/1.0')
    const body = c.req.method === 'GET' || c.req.method === 'HEAD' ? undefined : await c.req.arrayBuffer()
    const upstream = await fetch(dest, {
      method: c.req.method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(240_000)]),
    })
    if (upstream.status >= 300 && upstream.status < 400) {
      return c.json({ error: 'Upstream redirects are not allowed' }, 502)
    }
    const respHeaders = new Headers()
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (!STRIPPED_UPSTREAM_HEADERS.has(lower) && !lower.startsWith('access-control-')) respHeaders.set(key, value)
    })
    const isGeminiSse =
      target.origin === 'https://generativelanguage.googleapis.com'
      && proxyPath.endsWith('/chat/completions')
      && /\btext\/event-stream\b/i.test(upstream.headers.get('content-type') || '')
    const streamBody = upstream.body && isGeminiSse ? normalizeGeminiStream(upstream.body) : upstream.body
    return new Response(streamBody, { status: upstream.status, headers: respHeaders })
  })

  return app
}

function loadDotEnvIfPresent(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../../../../.env'),
  ]
  for (const file of new Set(candidates)) {
    if (!existsSync(file)) continue
    for (const rawLine of readFileSync(file, 'utf-8').split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const key = line.slice(0, eq).trim()
      if (!key || process.env[key] !== undefined) continue
      let val = line.slice(eq + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      process.env[key] = val
    }
    break
  }
}

const STATIC_FILE_EXT_RE = /\.[a-z0-9]{1,8}$/i

export function shouldFallbackToSpaIndex(relPath: string): boolean {
  if (!relPath || relPath === 'index.html') return true
  if (relPath.startsWith('assets/') || relPath.startsWith('market-data/')) return false
  return !STATIC_FILE_EXT_RE.test(relPath)
}

export function cacheControlForStatic(relPath: string): string {
  return relPath.startsWith('assets/')
    ? 'public, max-age=31536000, immutable'
    : 'no-cache'
}

function safeDecodePath(reqPath: string): string | null {
  try {
    return decodeURIComponent(reqPath.split('?')[0] || '/')
  } catch {
    return null
  }
}

async function tryServeStatic(res: ServerResponse, distDir: string, reqPath: string): Promise<'served' | 'bad_request' | 'not_found'> {
  const cleanPath = safeDecodePath(reqPath)
  if (cleanPath === null) return 'bad_request'
  const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '')
  const resolvedDist = path.resolve(distDir)
  const candidate = path.resolve(resolvedDist, rel)
  if (candidate !== resolvedDist && !candidate.startsWith(resolvedDist + path.sep)) return 'not_found'

  // Never serve index.html for missing JS/CSS/asset requests (prevents MIME-mismatch chunk crashes).
  const targets = shouldFallbackToSpaIndex(rel)
    ? [candidate, path.join(distDir, 'index.html')]
    : [candidate]

  for (const file of targets) {
    try {
      const stat = await fs.stat(file)
      if (!stat.isFile()) continue
      const ext = path.extname(file).toLowerCase()
      const servedRel = file === candidate ? rel : 'index.html'
      const content = await fs.readFile(file)
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': cacheControlForStatic(servedRel),
      })
      res.end(content)
      return 'served'
    } catch {
      continue
    }
  }
  return 'not_found'
}

async function toWebRequest(req: IncomingMessage, hostHeader: string, signal: AbortSignal): Promise<Request> {
  const url = `http://${hostHeader}${req.url || '/'}`
  const headers = new Headers()
  for (const [key, val] of Object.entries(req.headers)) {
    if (Array.isArray(val)) val.forEach((v) => headers.append(key, String(v)))
    else if (typeof val === 'string') headers.set(key, val)
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  const body = hasBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined
  return new Request(url, {
    method: req.method,
    headers,
    body,
    signal,
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit)
}

export function startSelfHostServer() {
  loadDotEnvIfPresent()
  const host = process.env.HOST?.trim() || '127.0.0.1'
  const port = Number(process.env.PORT || 8787)
  const distDir = path.resolve(process.env.WEB_DIST_DIR?.trim() || DEFAULT_WEB_DIST)
  const app = createSelfHostApp()
  const env = buildEnvFromProcess()

  const server = http.createServer(async (req, res) => {
    try {
      const reqPath = req.url || '/'
      if (reqPath.startsWith('/api/')) {
        const ac = new AbortController()
        res.on('close', () => {
          if (!res.writableEnded) ac.abort()
        })
        const rawHost = req.headers.host
        const hostHeader = (Array.isArray(rawHost) ? rawHost[0] : rawHost) || `${host}:${port}`
        const webReq = await toWebRequest(req, hostHeader, ac.signal)
        const webRes = await app.fetch(webReq, env)
        const outHeaders: Record<string, string | string[]> = {}
        webRes.headers.forEach((v, k) => { outHeaders[k] = v })
        res.writeHead(webRes.status, outHeaders)
        if (!webRes.body) {
          res.end()
          return
        }
        const reader = webRes.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          res.write(value)
        }
        res.end()
        return
      }
      const status = await tryServeStatic(res, distDir, reqPath)
      if (status === 'bad_request') {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' })
        res.end(JSON.stringify({ error: 'Malformed request path' }))
      } else if (status === 'not_found') {
        const cleanRel = (safeDecodePath(reqPath) || '/').replace(/^\/+/, '')
        const msg = shouldFallbackToSpaIndex(cleanRel)
          ? 'Web build not found; run pnpm --filter @wyckoff/web build first.'
          : 'Not Found'
        res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' })
        res.end(JSON.stringify({ error: msg }))
      }
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end()
        return
      }
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Internal Server Error' }))
    }
  })

  server.listen(port, host, () => {
    console.info(`[wyckoff-selfhost] listening on http://${host}:${port} (markets: US & Crypto via TradingView)`)
  })
  return server
}

if (
  process.argv[1]
  && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()
) {
  startSelfHostServer()
}
