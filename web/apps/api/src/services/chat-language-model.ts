import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import type { LanguageModel, ToolSet } from 'ai'
import {
  DEEPSEEK_AGENT_MAX_OUTPUT_TOKENS,
  DEEPSEEK_OFFICIAL_ORIGIN,
  GEMINI_AGENT_MAX_OUTPUT_TOKENS,
  GEMINI_OFFICIAL_ORIGIN,
  MUSE_AGENT_MAX_OUTPUT_TOKENS,
  MUSE_OFFICIAL_ORIGIN,
  deepSeekResponsesReasoningBody,
  deepSeekThinkingBody,
  geminiThinkingBody,
  isDeepSeekV4Model,
  isGeminiThinkingModel,
  isMuseModel,
  isOfficialDeepSeek,
  isOfficialGemini,
  isOfficialMuse,
  museChatThinkingBody,
  museResponsesReasoningBody,
  resolveOfficialDeepSeekModel,
  type DeepSeekReasoningLevel,
  type MuseReasoningLevel,
  type ReasoningEffort,
} from '@wyckoff/shared'

export type ChatLanguageModelConfig = {
  provider: string
  model: string
  api_key: string
  base_url: string
  protocol?: 'openai' | 'anthropic'
  reasoning_level?: DeepSeekReasoningLevel | MuseReasoningLevel | ReasoningEffort
}

export type ResolvedChatLanguageModel = {
  model: LanguageModel
  nestedModel: LanguageModel
  providerTools: ToolSet
  transport: 'chat' | 'responses'
  maxOutputTokens?: number
}

export function supportsDeepSeekWebSearch(provider: string, model: string, baseUrl = ''): boolean {
  return isOfficialDeepSeek(provider, model, baseUrl)
}

/** DeepSeek Responses docs use root origin; chat completions keep `/v1`. */
export function deepSeekResponsesBaseUrl(chatBaseUrl: string): string {
  try {
    const url = new URL(chatBaseUrl)
    const path = url.pathname.replace(/\/+$/, '')
    if (path === '/v1' || path.endsWith('/v1')) {
      url.pathname = path.slice(0, -3) || '/'
      const trimmedPath = url.pathname.replace(/\/+$/, '')
      return trimmedPath && trimmedPath !== '/' ? `${url.origin}${trimmedPath}` : url.origin
    }
    return `${url.origin}${path || ''}`.replace(/\/+$/, '') || url.origin
  } catch {
    return DEEPSEEK_OFFICIAL_ORIGIN
  }
}

export function resolveChatLanguageModel(
  config: ChatLanguageModelConfig,
  fetchImpl: typeof globalThis.fetch,
  nestedFetchImpl: typeof globalThis.fetch = fetchImpl,
): ResolvedChatLanguageModel {
  if (config.protocol === 'anthropic') {
    const provider = createAnthropic({ apiKey: config.api_key, baseURL: config.base_url, fetch: fetchImpl })
    const model = provider.chat(config.model)
    return { model, nestedModel: model, providerTools: {}, transport: 'chat' }
  }

  if (isOfficialMuse(config.provider, config.model, config.base_url)) {
    const provider = createOpenAI({
      apiKey: config.api_key,
      baseURL: config.base_url,
      fetch: fetchImpl,
    })
    const museNestedProvider = nestedFetchImpl === fetchImpl
      ? provider
      : createOpenAI({ apiKey: config.api_key, baseURL: config.base_url, fetch: nestedFetchImpl })
    return {
      model: provider.responses(config.model),
      nestedModel: museNestedProvider.chat(config.model),
      providerTools: {},
      transport: 'responses',
      maxOutputTokens: MUSE_AGENT_MAX_OUTPUT_TOKENS,
    }
  }

  const resolvedConfig = resolveOfficialDeepSeekModel(config.provider, config.model, config.base_url)
  const modelName = resolvedConfig.model
  const nestedProvider = createOpenAI({
    apiKey: config.api_key,
    baseURL: config.base_url,
    fetch: nestedFetchImpl,
  })
  const nestedModel = nestedProvider.chat(modelName)
  if (isOfficialGemini(config.provider, modelName, config.base_url)) {
    const mainProvider = nestedFetchImpl === fetchImpl
      ? nestedProvider
      : createOpenAI({ apiKey: config.api_key, baseURL: config.base_url, fetch: fetchImpl })
    return {
      model: mainProvider.chat(modelName),
      nestedModel,
      providerTools: {},
      transport: 'chat',
      maxOutputTokens: GEMINI_AGENT_MAX_OUTPUT_TOKENS,
    }
  }
  if (!supportsDeepSeekWebSearch(config.provider, modelName, config.base_url)) {
    return { model: nestedModel, nestedModel, providerTools: {}, transport: 'chat' }
  }

  const provider = createOpenAI({
    apiKey: config.api_key,
    baseURL: deepSeekResponsesBaseUrl(config.base_url),
    fetch: fetchImpl,
  })
  return {
    model: provider.responses(modelName),
    nestedModel,
    providerTools: { web_search: provider.tools.webSearch({}) } as ToolSet,
    transport: 'responses',
    maxOutputTokens: DEEPSEEK_AGENT_MAX_OUTPUT_TOKENS,
  }
}

export function patchGeminiApiBody(
  requestUrl: string,
  body: BodyInit | null | undefined,
  requestedLevel?: string,
): BodyInit | null | undefined {
  if (typeof body !== 'string') return body
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return body
  }
  if (url.origin !== GEMINI_OFFICIAL_ORIGIN || !url.pathname.endsWith('/chat/completions')) return body
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    const model = String(parsed.model || '')
    if (!isGeminiThinkingModel(model)) return body
    return JSON.stringify({
      ...parsed,
      ...geminiThinkingBody(requestedLevel || 'high', model),
    })
  } catch {
    return body
  }
}

export function patchMuseApiBody(
  requestUrl: string,
  body: BodyInit | null | undefined,
  requestedLevel?: string,
): BodyInit | null | undefined {
  if (typeof body !== 'string') return body
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return body
  }
  if (url.origin !== MUSE_OFFICIAL_ORIGIN) return body
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    const model = String(parsed.model || '')
    if (!isMuseModel(model)) return body
    const isResponses = url.pathname.endsWith('/responses')
    const patched: Record<string, unknown> = {
      ...parsed,
      ...(isResponses
        ? museResponsesReasoningBody(requestedLevel, model)
        : museChatThinkingBody(requestedLevel, model)),
    }
    return JSON.stringify(patched)
  } catch {
    return body
  }
}

export function patchDeepSeekApiBody(
  requestUrl: string,
  body: BodyInit | null | undefined,
  requestedLevel?: DeepSeekReasoningLevel,
): BodyInit | null | undefined {
  if (typeof body !== 'string') return body
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return body
  }
  if (url.origin !== DEEPSEEK_OFFICIAL_ORIGIN) return body
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    const resolved = resolveOfficialDeepSeekModel('deepseek', String(parsed.model || ''), requestUrl)
    if (!isDeepSeekV4Model(resolved.model)) return body
    const isResponses = url.pathname.endsWith('/responses')
    const reasoningLevel = requestedLevel || resolved.reasoningLevel || (isResponses ? 'high' : 'off')
    const patched: Record<string, unknown> = {
      ...parsed,
      model: resolved.model,
      ...(isResponses ? deepSeekResponsesReasoningBody(reasoningLevel) : deepSeekThinkingBody(reasoningLevel)),
    }
    if (isResponses) {
      delete patched.temperature
      delete patched.top_p
    }
    return JSON.stringify(patched)
  } catch {
    return body
  }
}
