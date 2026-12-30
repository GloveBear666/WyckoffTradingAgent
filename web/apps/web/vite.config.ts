import { ALLOWED_PROXY_TARGET_ORIGINS, isSafeProviderBaseUrl } from '../../packages/shared/src/constants'
import { normalizeGeminiStream } from '../../packages/shared/src/gemini-sse-normalize'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import fs from 'node:fs/promises'
import { Readable } from 'node:stream'
import path from 'path'
import type { Plugin } from 'vite'
import { SPA_HTML_ENTRIES } from './src/lib/spa-html-entries'

const GEMINI_ORIGIN = 'https://generativelanguage.googleapis.com'
const SSE_CONTENT_RE = /\btext\/event-stream\b/i

const MARKET_DATA_FILES = new Set([
  'stock_list_cache.json',
  'us_meta.json',
  'hk_meta.json',
  'etf_cn_meta.json',
  'aliases.json',
])
const REPO_DATA_DIR = path.resolve(__dirname, '../../..', 'data')
const MARKET_UNIVERSE_DIR = path.join(REPO_DATA_DIR, 'market_universes')
const BUILD_VERSION = process.env.CF_PAGES_COMMIT_SHA || process.env.VITE_APP_VERSION || `local-${new Date().toISOString()}`
const BUILD_TIME = new Date().toISOString()

function sourceForMarketDataFile(file: string): string {
  return file === 'stock_list_cache.json'
    ? path.join(REPO_DATA_DIR, file)
    : path.join(MARKET_UNIVERSE_DIR, file)
}

const ALLOWED_DEV_PROXY_ORIGINS = new Set<string>(ALLOWED_PROXY_TARGET_ORIGINS)
const DEV_FORWARD_HEADERS = new Set(['authorization', 'content-type', 'accept', 'x-api-key', 'anthropic-version'])
const DEV_ALLOWED_METHODS = new Set(['GET', 'POST', 'OPTIONS'])
const DEV_MAX_PROXY_BODY = 4 * 1024 * 1024

function resolveDevProxyTarget(raw: string): URL | null {
  try {
    const extra = process.env.ALLOWED_CUSTOM_MODEL_ORIGINS
    const url = new URL(raw)
    if (!isSafeProviderBaseUrl(url.href, extra)) return null
    if (ALLOWED_DEV_PROXY_ORIGINS.has(url.origin)) return url
    const extras = String(extra || '').split(',').map((s) => s.trim()).filter(Boolean)
    return extras.some((item) => { try { return new URL(item).origin === url.origin } catch { return false } }) ? url : null
  } catch {
    return null
  }
}

function llmProxyPlugin(): Plugin {
  return {
    name: 'llm-proxy',
    configureServer(server) {
      server.middlewares.use('/api/llm-proxy', async (req, res) => {
        const method = req.method || 'POST'
        if (!DEV_ALLOWED_METHODS.has(method)) {
          res.statusCode = 405
          res.end(JSON.stringify({ error: 'Method is not allowed' }))
          return
        }
        const targetRaw = String(req.headers['x-target-url'] || '')
        const target = resolveDevProxyTarget(targetRaw)
        if (!target) {
          res.statusCode = 403
          res.end(JSON.stringify({ error: 'X-Target-URL is not allowed' }))
          return
        }

        const proxyUrl = new URL(req.url || '/', 'http://localhost')
        const url = `${target.href.replace(/\/$/, '')}${proxyUrl.pathname}${proxyUrl.search}`
        try {
          const chunks: Buffer[] = []
          let total = 0
          await new Promise<void>((resolve, reject) => {
            req.on('data', (chunk) => {
              const buf = Buffer.from(chunk)
              total += buf.length
              if (total > DEV_MAX_PROXY_BODY) {
                reject(new Error('Request body is too large'))
                return
              }
              chunks.push(buf)
            })
            req.on('end', () => resolve())
            req.on('error', reject)
          })
          const body = Buffer.concat(chunks)

          const fetchHeaders: Record<string, string> = { 'user-agent': 'wyckoff-dev-proxy/1.0' }
          for (const [key, value] of Object.entries(req.headers)) {
            const lower = key.toLowerCase()
            if (!DEV_FORWARD_HEADERS.has(lower) || !value) continue
            fetchHeaders[lower] = Array.isArray(value) ? value[0]! : value
          }

          const response = await fetch(url, {
            method,
            headers: fetchHeaders,
            body: body.length > 0 && method !== 'GET' ? body : undefined,
            redirect: 'manual',
            signal: AbortSignal.timeout(240_000),
          })
          if (response.status >= 300 && response.status < 400) {
            res.statusCode = 502
            res.end(JSON.stringify({ error: 'Upstream redirects are not allowed' }))
            return
          }

          res.statusCode = response.status
          for (const [key, value] of response.headers.entries()) {
            const lower = key.toLowerCase()
            if (['transfer-encoding', 'content-encoding', 'content-length', 'set-cookie'].includes(lower) || lower.startsWith('access-control-')) continue
            res.setHeader(key, value)
          }

          const contentType = response.headers.get('content-type') || ''
          const isGeminiChat = target.origin === GEMINI_ORIGIN && proxyUrl.pathname.endsWith('/chat/completions')
          if (isGeminiChat && SSE_CONTENT_RE.test(contentType) && response.body) {
            Readable.fromWeb(normalizeGeminiStream(response.body)).pipe(res)
            return
          }

          const responseBody = await response.arrayBuffer()
          res.end(Buffer.from(responseBody))
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err)
          res.statusCode = msg.includes('too large') ? 413 : 502
          res.end(JSON.stringify({ error: { message: `Proxy error: ${msg}` } }))
        }
      })
    },
  }
}

function marketDataPlugin(): Plugin {
  return {
    name: 'market-data',
    configureServer(server) {
      server.middlewares.use('/market-data', async (req, res, next) => {
        const url = new URL(req.url || '/', 'http://localhost')
        const file = path.basename(url.pathname)
        if (!MARKET_DATA_FILES.has(file)) {
          next()
          return
        }

        try {
          const body = await fs.readFile(sourceForMarketDataFile(file))
          res.statusCode = 200
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('cache-control', 'public, max-age=300')
          res.end(body)
        } catch (err: unknown) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
        }
      })
    },
    async writeBundle() {
      const outDir = path.resolve(__dirname, 'dist', 'market-data')
      await fs.mkdir(outDir, { recursive: true })
      await Promise.all(
        Array.from(MARKET_DATA_FILES, async (file) => {
          try {
            await fs.copyFile(sourceForMarketDataFile(file), path.join(outDir, file))
          } catch (err: unknown) {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
          }
        }),
      )
    },
  }
}

function appVersionPlugin(): Plugin {
  let outDir = path.resolve(__dirname, 'dist')
  return {
    name: 'app-version',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    async writeBundle() {
      await fs.mkdir(outDir, { recursive: true })
      await fs.writeFile(
        path.join(outDir, 'version.json'),
        JSON.stringify({ version: BUILD_VERSION, buildTime: BUILD_TIME }, null, 2),
      )
      const indexHtml = path.join(outDir, 'index.html')
      // Pretty URLs + 404.html 会让没有同名 html 的客户端路由变成 HTTP 404。
      // 生产 Web deployment health 用 curl --fail 打 /chat，必须有 chat.html。
      await Promise.all([
        fs.copyFile(indexHtml, path.join(outDir, '404.html')),
        ...SPA_HTML_ENTRIES.map((name) => fs.copyFile(indexHtml, path.join(outDir, `${name}.html`))),
      ])
    },
  }
}

function newsEventsPlugin(): Plugin {
  return {
    name: 'news-events',
    configureServer(server) {
      server.middlewares.use('/api/news-events', async (req, res) => {
        const { handleNewsEventsRequest } = await import('../../packages/shared/src/news-chart-events')
        const request = new Request(`http://${req.headers.host || 'localhost'}${req.url || '/api/news-events'}`)
        const response = await handleNewsEventsRequest(request)
        res.statusCode = response.status
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(await response.text())
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), llmProxyPlugin(), marketDataPlugin(), appVersionPlugin(), newsEventsPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(BUILD_VERSION),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
  },
})
