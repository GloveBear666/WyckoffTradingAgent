import { describe, expect, it, vi } from 'vitest'
import { verifyTradingViewAuth } from '@wyckoff/shared'
import { fetchProviderModels } from './settings'

describe('fetchProviderModels', () => {
  it('fetches official Gemini models via x-goog-api-key and filters non-chat models', async () => {
    const fetcher = vi.fn(async () => Response.json({
      models: [
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.1-pro-preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/imagen-3.0-generate-002', supportedGenerationMethods: ['generateContent'] },
      ],
    }))

    const list = await fetchProviderModels(
      'gemini',
      'AIza-test-key',
      'https://generativelanguage.googleapis.com/v1beta/openai',
      undefined,
      fetcher as never,
    )

    expect(fetcher).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-goog-api-key': 'AIza-test-key' }),
      }),
    )
    expect(list).toEqual(['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3.1-pro-preview'])
  })

  it('fetches Meta Muse / OpenAI-compatible models via Bearer token', async () => {
    const fetcher = vi.fn(async () => Response.json({
      data: [{ id: 'muse-ember-1.1' }, { id: 'muse-spark-1.3' }, { id: 'text-embedding-3-large' }],
    }))

    const list = await fetchProviderModels('muse', 'meta-key', 'https://api.meta.ai/v1', undefined, fetcher as never)

    expect(fetcher).toHaveBeenCalledWith(
      'https://api.meta.ai/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer meta-key' }),
      }),
    )
    expect(list).toEqual(['muse-spark-1.3', 'muse-ember-1.1'])
  })

  it('fetches Anthropic models with x-api-key and anthropic-version headers', async () => {
    const fetcher = vi.fn(async () => Response.json({
      data: [{ id: 'claude-sonnet-4-5' }, { id: 'claude-opus-4-1' }],
    }))

    const list = await fetchProviderModels('anthropic', 'sk-ant-test', 'https://api.anthropic.com', undefined, fetcher as never)

    expect(fetcher).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-api-key': 'sk-ant-test', 'anthropic-version': '2023-06-01' }),
      }),
    )
    expect(list).toEqual(['claude-sonnet-4-5', 'claude-opus-4-1'])
  })
})

describe('verifyTradingViewAuth', () => {
  function fakeJwt(payload: Record<string, unknown>): string {
    const enc = (obj: Record<string, unknown>) => btoa(JSON.stringify(obj)).replaceAll('+', '-').replaceAll('/', '_').replaceAll(/=+$/g, '')
    return `${enc({ alg: 'HS256' })}.${enc(payload)}.sig`
  }

  it('reports public mode when no cookie is provided', async () => {
    const status = await verifyTradingViewAuth({})
    expect(status).toEqual({ mode: 'public', authenticated: false, token: 'unauthorized_user_token' })
  })

  it('rejects cookies that exchange to unauthorized_user_token', async () => {
    const fetcher = vi.fn(async () => new Response('{"auth_token":"unauthorized_user_token"}', { status: 200 }))
    const status = await verifyTradingViewAuth({ sessionId: 'bad-sid', sessionIdSign: 'v3:bad' }, fetcher as never)
    expect(status.authenticated).toBe(false)
    expect(status.mode).toBe('session_cookie')
    expect(status.reason).toContain('匿名令牌')
  })

  it('accepts cookies that exchange to a real subscriber token and extracts plan hint', async () => {
    const token = fakeJwt({ user_id: 1, plan: 'pro' })
    const fetcher = vi.fn(async () => new Response(`{"auth_token":"${token}"}`, { status: 200 }))
    const status = await verifyTradingViewAuth({ sessionId: 'good-sid', sessionIdSign: 'v3:good' }, fetcher as never)
    expect(status.authenticated).toBe(true)
    expect(status.mode).toBe('session_cookie')
    expect(status.plan).toBe('pro')
    expect(fetcher).toHaveBeenCalledWith(
      'https://www.tradingview.com/chart/',
      expect.objectContaining({ headers: expect.objectContaining({ Cookie: 'sessionid=good-sid; sessionid_sign=v3:good' }) }),
    )
  })
})
