import {
  normalizeGeminiStream,
} from '../../../packages/shared/src/gemini-sse-normalize'
import {
  ALLOWED_PROXY_TARGET_ORIGINS,
  isSafeProviderBaseUrl,
} from '../../../packages/shared/src/constants'

const LOCAL_ALLOWED_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:8787',
  'http://127.0.0.1:8787',
])
const ALLOWED_METHODS = new Set(['GET', 'POST', 'OPTIONS'])
const MAX_BODY_BYTES = 2 * 1024 * 1024
const UPSTREAM_TIMEOUT_MS = 60_000

function isAllowedOrigin(origin: string | null, env?: { ALLOWED_ORIGINS?: string }): boolean {
  if (!origin) return false
  if (LOCAL_ALLOWED_ORIGINS.has(origin)) return true
  const extra = String(env?.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)
  return extra.includes(origin)
}

function corsHeaders(origin: string | null, env?: { ALLOWED_ORIGINS?: string }): Record<string, string> {
  return {
    ...(origin && isAllowedOrigin(origin, env) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type, accept, x-api-key, anthropic-version, x-target-url',
    'Access-Control-Max-Age': '86400',
  }
}

const FORWARD_HEADERS = new Set([
  'authorization',
  'content-type',
  'accept',
  'x-api-key',
  'anthropic-version',
])

const ALLOWED_TARGET_ORIGINS: Set<string> = new Set(ALLOWED_PROXY_TARGET_ORIGINS)
const SSE_CONTENT_RE = /\btext\/event-stream\b/i

function normalizeTargetUrl(raw: string, extraAllowedOrigins?: string): URL | null {
  try {
    const url = new URL(raw)
    if (!isSafeProviderBaseUrl(url.href, extraAllowedOrigins)) return null
    if (ALLOWED_TARGET_ORIGINS.has(url.origin)) return url
    const extra = String(extraAllowedOrigins || '').split(',').map((s) => s.trim()).filter(Boolean)
    if (extra.some((item) => { try { return new URL(item).origin === url.origin } catch { return false } })) {
      return url
    }
    return null
  } catch {
    return null
  }
}

function joinTargetUrl(targetUrl: URL, proxyPath: string, search: string): string {
  const base = targetUrl.href.replace(/\/$/, '')
  return `${base}${proxyPath}${search}`
}

function isGeminiChatCompletion(targetUrl: URL, proxyPath: string): boolean {
  return targetUrl.origin === 'https://generativelanguage.googleapis.com' && proxyPath.endsWith('/chat/completions')
}

export const onRequest: PagesFunction<{ ALLOWED_ORIGINS?: string; ALLOWED_CUSTOM_MODEL_ORIGINS?: string; SELFHOST_AUTH_TOKEN?: string }> = async (context) => {
  const { request, env } = context
  const origin = request.headers.get('Origin')
  const cors = corsHeaders(origin, env)

  if (origin && !isAllowedOrigin(origin, env)) {
    return Response.json({ error: 'Origin is not allowed' }, { status: 403 })
  }
  if (!ALLOWED_METHODS.has(request.method)) {
    return Response.json({ error: 'Method is not allowed' }, { status: 405, headers: cors })
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: cors })
  }

  const requiredToken = env?.SELFHOST_AUTH_TOKEN?.trim()
  if (requiredToken) {
    const supplied = request.headers.get('X-Selfhost-Token')?.trim() || ''
    if (supplied !== requiredToken) {
      return Response.json({ error: 'Unauthorized' }, { status: 401, headers: cors })
    }
  }

  const targetUrl = request.headers.get('X-Target-URL')
  if (!targetUrl) {
    return Response.json({ error: 'Missing X-Target-URL header' }, { status: 400 })
  }
  const target = normalizeTargetUrl(targetUrl, env?.ALLOWED_CUSTOM_MODEL_ORIGINS)
  if (!target) {
    return Response.json({ error: 'X-Target-URL is not allowed' }, { status: 403, headers: cors })
  }

  const url = new URL(request.url)
  const proxyPath = url.pathname.replace('/api/llm-proxy', '')
  const dest = joinTargetUrl(target, proxyPath, url.search)
  const contentLength = Number(request.headers.get('content-length') || '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return Response.json({ error: 'Request body is too large' }, { status: 413, headers: cors })
  }
  const body = request.method !== 'GET'
    ? await request.arrayBuffer()
    : undefined
  if (body && body.byteLength > MAX_BODY_BYTES) {
    return Response.json({ error: 'Request body is too large' }, { status: 413, headers: cors })
  }

  const headers = new Headers()
  request.headers.forEach((value, key) => {
    if (FORWARD_HEADERS.has(key)) headers.set(key, value)
  })
  headers.set('user-agent', 'wyckoff-agent/1.0')

  try {
    const response = await fetch(dest, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
    if (response.status >= 300 && response.status < 400) {
      return Response.json({ error: 'Upstream redirects are not allowed' }, { status: 502, headers: cors })
    }

    const respHeaders = new Headers()
    response.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (!['transfer-encoding', 'content-encoding', 'content-length', 'set-cookie'].includes(lower) && !lower.startsWith('access-control-')) {
        respHeaders.set(key, value)
      }
    })
    for (const [key, value] of Object.entries(cors)) respHeaders.set(key, value)
    respHeaders.set('X-Wyckoff-Proxy-Target', target.origin)

    const respBody = response.body
    const contentType = response.headers.get('content-type') || ''
    const responseBody = respBody && isGeminiChatCompletion(target, proxyPath) && SSE_CONTENT_RE.test(contentType)
      ? normalizeGeminiStream(respBody)
      : respBody

    return new Response(responseBody, {
      status: response.status,
      headers: respHeaders,
    })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return Response.json({ error: { message: `Proxy error: ${msg}` } }, { status: 502 })
  }
}
