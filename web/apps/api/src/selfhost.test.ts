import { describe, expect, it, vi } from 'vitest'
import { fetchTradingViewQuotes, isSafeProviderBaseUrl } from '@wyckoff/shared'
import { cacheControlForStatic, createSelfHostApp, shouldFallbackToSpaIndex } from './selfhost'

describe('selfhost static routing', () => {
  it('allows SPA index fallback only for client routes, never for missing assets or files', () => {
    expect(shouldFallbackToSpaIndex('')).toBe(true)
    expect(shouldFallbackToSpaIndex('index.html')).toBe(true)
    expect(shouldFallbackToSpaIndex('portfolio')).toBe(true)
    expect(shouldFallbackToSpaIndex('settings/models')).toBe(true)

    expect(shouldFallbackToSpaIndex('assets/portfolio-oldhash.js')).toBe(false)
    expect(shouldFallbackToSpaIndex('assets/index-oldhash.css')).toBe(false)
    expect(shouldFallbackToSpaIndex('market-data/us_meta.json')).toBe(false)
    expect(shouldFallbackToSpaIndex('version.json')).toBe(false)
    expect(shouldFallbackToSpaIndex('favicon.svg')).toBe(false)
  })

  it('marks only hashed assets immutable and keeps index/version/metadata no-cache', () => {
    expect(cacheControlForStatic('assets/portfolio-mIQ7Z8u0.js')).toBe('public, max-age=31536000, immutable')
    expect(cacheControlForStatic('index.html')).toBe('no-cache')
    expect(cacheControlForStatic('version.json')).toBe('no-cache')
    expect(cacheControlForStatic('sw.js')).toBe('no-cache')
    expect(cacheControlForStatic('manifest.webmanifest')).toBe('no-cache')
  })
})

describe('selfhost API security hardening', () => {
  it('protects /api/llm-proxy and /api/market with SELFHOST_AUTH_TOKEN and restricts methods', async () => {
    const app = createSelfHostApp()
    const env = { SELFHOST_MODE: 'true', SELFHOST_AUTH_TOKEN: 'secret-token-123' }

    const unauthProxy = await app.request('/api/llm-proxy/chat/completions', {
      method: 'POST',
      headers: { 'X-Target-URL': 'https://api.openai.com/v1', Authorization: 'Bearer llm-key' },
    }, env)
    expect(unauthProxy.status).toBe(401)

    const badMethod = await app.request('/api/llm-proxy/api/delete', {
      method: 'DELETE',
      headers: { 'X-Target-URL': 'https://api.openai.com/v1', 'X-Selfhost-Token': 'secret-token-123' },
    }, env)
    expect(badMethod.status).toBe(405)

    const unauthMarket = await app.request('/api/market/overview', {}, env)
    expect(unauthMarket.status).toBe(401)
  })

  it('blocks IPv4-mapped IPv6 and unspecified addresses in isSafeProviderBaseUrl', () => {
    expect(isSafeProviderBaseUrl('https://[::ffff:169.254.169.254]/latest')).toBe(false)
    expect(isSafeProviderBaseUrl('https://[::ffff:127.0.0.1]/v1')).toBe(false)
    expect(isSafeProviderBaseUrl('https://[::]/v1')).toBe(false)
    expect(isSafeProviderBaseUrl('https://generativelanguage.googleapis.com/v1beta/openai')).toBe(true)
  })

  it('resolves unlisted NYSE tickers under canonical US quote keys', async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({
      data: [
        { s: 'NYSE:KO', d: ['KO', 'Coca-Cola', 60, 62, 59, 61.5, 1.25, 1000000, 61500000] },
      ],
    }), { status: 200 }))
    const quotes = await fetchTradingViewQuotes(['KO.US'], mockFetch as unknown as typeof fetch)
    expect(quotes['NYSE:KO']?.close).toBe(61.5)
    expect(quotes['NASDAQ:KO']?.close).toBe(61.5)
  })
})
