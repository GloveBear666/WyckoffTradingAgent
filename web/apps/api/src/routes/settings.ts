import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { generateText } from 'ai'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  PROVIDER_BASE_URLS,
  PROVIDER_DEFAULT_MODELS,
  PROVIDER_PRESET_MODELS,
  fetchTradingViewBars,
  fetchTradingViewQuotes,
  isAllowedModelBaseUrl,
  isSafeProviderBaseUrl,
  resolveOfficialDeepSeekModel,
  verifyTradingViewAuth,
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

const SHORT_STR = z.string().max(256)
const SECRET_STR = z.string().max(1024)
const CUSTOM_PROVIDER_SCHEMA = z.record(z.string().max(64), z.record(z.string().max(64), z.string().max(1024)))
const SELFHOST_SETTINGS_SCHEMA = z.object({
  user_id: SHORT_STR.optional(),
  chat_provider: SHORT_STR.optional(),
  reasoning_effort: z.enum(['low', 'medium', 'high', 'max']).optional(),
  tool_reasoning_effort: z.enum(['inherit', 'low', 'medium', 'high', 'max']).optional(),
  gemini_api_key: SECRET_STR.optional(),
  gemini_model: SHORT_STR.optional(),
  gemini_base_url: SHORT_STR.optional(),
  muse_api_key: SECRET_STR.optional(),
  muse_model: SHORT_STR.optional(),
  muse_base_url: SHORT_STR.optional(),
  openai_api_key: SECRET_STR.optional(),
  openai_model: SHORT_STR.optional(),
  openai_base_url: SHORT_STR.optional(),
  deepseek_api_key: SECRET_STR.optional(),
  deepseek_model: SHORT_STR.optional(),
  deepseek_base_url: SHORT_STR.optional(),
  anthropic_api_key: SECRET_STR.optional(),
  anthropic_model: SHORT_STR.optional(),
  anthropic_base_url: SHORT_STR.optional(),
  custom_providers: z.union([CUSTOM_PROVIDER_SCHEMA, z.string().max(16_384)]).optional(),
  tradingview_session_id: SECRET_STR.optional(),
  tradingview_session_id_sign: SECRET_STR.optional(),
  tradingview_webhook_secret: SECRET_STR.optional(),
  feishu_webhook: SECRET_STR.optional(),
  wecom_webhook: SECRET_STR.optional(),
  dingtalk_webhook: SECRET_STR.optional(),
  tg_bot_token: SECRET_STR.optional(),
  tg_chat_id: SHORT_STR.optional(),
}).strip()

settingsRoutes.put('/', async (c) => {
  if (!isSelfHostMode(c.env)) return c.json({ message: 'Use Supabase user_settings when Supabase is configured' })
  const raw = await c.req.json<Record<string, unknown>>().catch(() => null)
  const parsed = SELFHOST_SETTINGS_SCHEMA.safeParse(raw)
  if (!parsed.success) {
    return c.json({ error: 'Invalid settings payload' }, 400)
  }
  const saved = await saveSelfHostSettings(c.env, c.get('auth').userId, parsed.data)
  return c.json(saved)
})

settingsRoutes.post('/models', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = MODEL_LIST_SCHEMA.safeParse(body)
  if (!parsed.success) return c.json({ ok: false, live: false, models: [], error: '请先输入有效的 API Key' }, 400)

  const { provider, api_key: apiKey, base_url: rawBaseUrl } = parsed.data
  const presets = [...PROVIDER_PRESET_MODELS[provider]]
  const baseUrl = allowedProviderBaseUrl(provider, rawBaseUrl, c.env.ALLOWED_CUSTOM_MODEL_ORIGINS)
  if (!baseUrl) {
    return c.json({ ok: false, live: false, models: presets, error: 'Base URL 不在安全允许列表内，已展示内置模型列表' })
  }

  try {
    const liveModels = await fetchProviderModels(provider, apiKey, baseUrl, c.req.raw.signal)
    if (liveModels.length > 0) {
      return c.json({ ok: true, live: true, provider, models: liveModels })
    }
    return c.json({ ok: true, live: false, provider, models: presets })
  } catch (error) {
    return c.json({
      ok: false,
      live: false,
      provider,
      models: presets,
      error: normalizeConnectivityError(error),
    })
  }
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
  const saved = isSelfHostMode(c.env) ? await loadSelfHostSettings(c.env, c.get('auth').userId) : {}
  const sessionId = body.tradingview_session_id?.trim() || String(saved.tradingview_session_id || c.env.TRADINGVIEW_SESSION_ID || '').trim() || undefined
  const sessionIdSign = body.tradingview_session_id_sign?.trim() || String(saved.tradingview_session_id_sign || c.env.TRADINGVIEW_SESSION_ID_SIGN || '').trim() || undefined
  const authToken = c.env.TRADINGVIEW_AUTH_TOKEN?.trim() || undefined

  try {
    const authStatus = await verifyTradingViewAuth({ sessionId, sessionIdSign, authToken })
    if (authStatus.mode !== 'public' && !authStatus.authenticated) {
      return c.json({
        ok: false,
        source: 'tradingview',
        mode: authStatus.mode,
        authenticated: false,
        token_exchange_ok: false,
        reason: authStatus.reason,
        error: `TradingView 订阅 Cookie 校验未通过：${authStatus.reason || '未能换取有效登录令牌'}（未生效，当前只能回退为公开行情）`,
      }, 422)
    }
    const [quotes, bars] = await Promise.all([
      fetchTradingViewQuotes(['NASDAQ:AAPL', 'BINANCE:BTCUSDT']),
      fetchTradingViewBars({
        symbol: 'NASDAQ:AAPL',
        interval: '1D',
        bars: 15,
        auth: { authToken: authStatus.token },
        timeoutMs: 10_000,
      }),
    ])
    const planLabel = authStatus.plan ? `，计划=${authStatus.plan}` : ''
    const authSummary = authStatus.authenticated
      ? `订阅 Cookie 鉴权通过${planLabel}`
      : '当前为公开匿名通道（未填 sessionid）'
    return c.json({
      ok: true,
      source: 'tradingview',
      mode: authStatus.mode,
      authenticated: authStatus.authenticated,
      token_exchange_ok: authStatus.authenticated,
      plan: authStatus.plan ?? null,
      symbol: 'NASDAQ:AAPL',
      rows: bars.length,
      quotesCount: Object.keys(quotes).length,
      message: `TradingView 连通性正常（${authSummary}，获取 ${bars.length} 根日 K，美股+加密货币报价可用）`,
    })
  } catch (error) {
    return c.json({ ok: false, error: normalizeConnectivityError(error) }, 502)
  }
})

const MODEL_LIST_SCHEMA = z.object({
  provider: z.enum(['gemini', 'muse', 'openai', 'deepseek', 'anthropic']),
  api_key: z.string().trim().min(1),
  base_url: z.string().trim().optional().default(''),
})

const MODEL_TEST_SCHEMA = z.object({
  provider: z.enum(['gemini', 'muse', 'openai', 'deepseek', 'anthropic']),
  api_key: z.string().trim().min(1),
  model: z.string().trim().min(1),
  base_url: z.string().trim().optional().default(''),
})

const NON_CHAT_MODEL_RE = /(?:embedding|embed|imagen|veo|aqa|tts|whisper|dall-e|moderation|sora|audio-preview|transcribe|realtime|babbage|davinci)/i

export async function fetchProviderModels(
  provider: Provider,
  apiKey: string,
  baseUrl: string,
  signal?: AbortSignal,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<string[]> {
  const cleanBase = baseUrl.replace(/\/+$/, '')
  const isOfficialGemini = provider === 'gemini' && cleanBase.startsWith('https://generativelanguage.googleapis.com')
  const url = isOfficialGemini
    ? 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100'
    : provider === 'anthropic'
      ? `${cleanBase}/v1/models`
      : `${cleanBase}/models`

  const headers: Record<string, string> = { Accept: 'application/json' }
  if (isOfficialGemini) {
    headers['x-goog-api-key'] = apiKey
  } else if (provider === 'anthropic') {
    headers['x-api-key'] = apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else {
    headers.Authorization = `Bearer ${apiKey}`
  }

  const timeout = AbortSignal.timeout(12_000)
  const effectiveSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const resp = await fetcher(url, { headers, redirect: 'manual', signal: effectiveSignal })
  if (!resp.ok) {
    throw new Error(`拉取模型列表失败 (HTTP ${resp.status})`)
  }
  const payload = (await resp.json().catch(() => ({}))) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>
    data?: Array<{ id?: string }>
  }
  return extractModelIds(provider, payload)
}

function extractModelIds(
  provider: Provider,
  payload: { models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>; data?: Array<{ id?: string }> },
): string[] {
  const rawIds: string[] = []
  if (Array.isArray(payload.models)) {
    for (const item of payload.models) {
      const methods = item.supportedGenerationMethods
      if (Array.isArray(methods) && !methods.includes('generateContent')) continue
      const id = String(item.name || '').replace(/^models\//, '').trim()
      if (id && !NON_CHAT_MODEL_RE.test(id)) rawIds.push(id)
    }
  }
  if (Array.isArray(payload.data)) {
    for (const item of payload.data) {
      const id = String(item.id || '').trim()
      if (id && !NON_CHAT_MODEL_RE.test(id)) rawIds.push(id)
    }
  }
  const presets = PROVIDER_PRESET_MODELS[provider]
  const seen = new Set<string>()
  const ordered: string[] = []
  // Keep known recommended presets first when present in live results.
  for (const preferred of presets) {
    if (rawIds.includes(preferred) && !seen.has(preferred)) {
      seen.add(preferred)
      ordered.push(preferred)
    }
  }
  for (const id of rawIds.sort()) {
    if (!seen.has(id)) {
      seen.add(id)
      ordered.push(id)
    }
  }
  return ordered
}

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
    const anthropicFetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, { ...init, redirect: 'manual' })
    return createAnthropic({ apiKey: config.api_key, baseURL: config.base_url, fetch: anthropicFetch }).chat(config.model)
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
