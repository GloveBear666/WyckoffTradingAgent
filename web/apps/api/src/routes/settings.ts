import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { generateText } from 'ai'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  PROVIDER_BASE_URLS,
  PROVIDER_DEFAULT_MODELS,
  fetchTradingViewBars,
  fetchTradingViewQuotes,
  isAllowedModelBaseUrl,
  isSafeProviderBaseUrl,
  resolveOfficialDeepSeekModel,
  type Provider,
} from '@wyckoff/shared'
import { authMiddleware, type AuthContext } from '../middleware/auth'
import type { Env } from '../app'
import { patchDeepSeekApiBody, patchMuseApiBody } from '../services/chat-language-model'
import { isSelfHostMode, loadSelfHostSettings, saveSelfHostSettings } from '../services/selfhost-store'

type SettingsBindings = { Bindings: Env; Variables: { auth: AuthContext } }
type ModelTestConfig = z.infer<typeof MODEL_TEST_SCHEMA>

export const settingsRoutes = new Hono<SettingsBindings>()

settingsRoutes.use('*', authMiddleware)

settingsRoutes.get('/', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ message: 'Use Supabase user_settings when Supabase is configured' })
  const settings = await loadSelfHostSettings(c.env, c.get('auth').userId)
  return c.json(settings)
})

settingsRoutes.put('/', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ message: 'Use Supabase user_settings when Supabase is configured' })
  const body = await c.req.json<Record<string, unknown>>().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Invalid settings payload' }, 400)
  }
  const saved = await saveSelfHostSettings(c.env, c.get('auth').userId, body)
  return c.json(saved)
})

settingsRoutes.post('/test-model', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = MODEL_TEST_SCHEMA.safeParse(body)
  if (!parsed.success) return c.json({ ok: false, error: '模型配置不完整' }, 400)

  const config = normalizeModelConfig(parsed.data)
  const baseUrl = allowedProviderBaseUrl(config.provider, config.base_url, c.env.ALLOWED_CUSTOM_MODEL_ORIGINS)
  if (!baseUrl) return c.json({ ok: false, error: '模型 Base URL 不在安全允许列表内' }, 400)

  try {
    const result = await generateText({
      model: providerModel({ ...config, base_url: baseUrl }),
      prompt: '请仅回复 OK。这是一条 Wyckoff 设置页模型连通性测试请求。',
      temperature: 0,
      maxOutputTokens: 16,
      abortSignal: c.req.raw.signal,
    })
    return c.json({
      ok: true,
      provider: config.provider,
      model: config.model,
      message: '模型连通性正常',
      sample: result.text.slice(0, 40),
    })
  } catch (error) {
    return c.json({ ok: false, error: normalizeConnectivityError(error) }, 502)
  }
})

settingsRoutes.post('/test-data-source', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    tradingview_session_id?: string
    tradingview_session_id_sign?: string
  }
  const sessionId = body.tradingview_session_id?.trim() || c.env.TRADINGVIEW_SESSION_ID?.trim() || undefined
  const sessionIdSign = body.tradingview_session_id_sign?.trim() || c.env.TRADINGVIEW_SESSION_ID_SIGN?.trim() || undefined
  const authToken = c.env.TRADINGVIEW_AUTH_TOKEN?.trim() || undefined

  try {
    const [quotes, bars] = await Promise.all([
      fetchTradingViewQuotes(['NASDAQ:AAPL', 'BINANCE:BTCUSDT']),
      fetchTradingViewBars({
        symbol: 'NASDAQ:AAPL',
        interval: '1D',
        bars: 15,
        auth: { sessionId, sessionIdSign, authToken },
        timeoutMs: 10_000,
      }),
    ])
    return c.json({
      ok: true,
      source: 'tradingview',
      authenticated: Boolean(sessionId || authToken),
      symbol: 'NASDAQ:AAPL',
      rows: bars.length,
      quotesCount: Object.keys(quotes).length,
      message: `TradingView 连通性正常（获取 ${bars.length} 根日 K，美股+加密货币实时报价可用）`,
    })
  } catch (error) {
    return c.json({ ok: false, error: normalizeConnectivityError(error) }, 502)
  }
})

const MODEL_TEST_SCHEMA = z.object({
  provider: z.enum(['gemini', 'muse', 'openai', 'deepseek', 'anthropic']),
  api_key: z.string().trim().min(1),
  model: z.string().trim().min(1),
  base_url: z.string().trim().optional().default(''),
})

function normalizeModelConfig(config: ModelTestConfig): Required<ModelTestConfig> {
  const provider = config.provider
  return {
    provider,
    api_key: config.api_key,
    model: config.model || PROVIDER_DEFAULT_MODELS[provider],
    base_url: config.base_url || providerDefaultBaseUrl(provider),
  }
}

function providerDefaultBaseUrl(provider: Provider): string {
  return PROVIDER_BASE_URLS[provider]
}

function allowedProviderBaseUrl(provider: Provider, raw: string, extraAllowedOrigins?: string): string {
  const baseUrl = raw || providerDefaultBaseUrl(provider)
  return isSafeProviderBaseUrl(baseUrl, extraAllowedOrigins) && isAllowedModelBaseUrl(baseUrl, extraAllowedOrigins)
    ? baseUrl
    : ''
}

function providerModel(config: Required<ModelTestConfig>) {
  if (config.provider === 'anthropic') {
    return createAnthropic({ apiKey: config.api_key, baseURL: config.base_url }).chat(config.model)
  }
  const resolved = resolveOfficialDeepSeekModel(config.provider, config.model, config.base_url)
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const requestUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let body = init?.body
    if (config.provider === 'deepseek') body = patchDeepSeekApiBody(requestUrl, body, 'off')
    if (config.provider === 'muse') body = patchMuseApiBody(requestUrl, body, 'minimal')
    return globalThis.fetch(input, { ...init, body, redirect: 'manual' })
  }
  return createOpenAI({ apiKey: config.api_key, baseURL: config.base_url, fetch: fetchImpl }).chat(resolved.model)
}

function normalizeConnectivityError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error || '连通性测试失败')
}
