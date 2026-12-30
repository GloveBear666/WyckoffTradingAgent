import {
  DEEPSEEK_AGENT_MAX_OUTPUT_TOKENS,
  DEEPSEEK_REPORT_MAX_OUTPUT_TOKENS,
  GEMINI_AGENT_MAX_OUTPUT_TOKENS,
  GEMINI_REPORT_MAX_OUTPUT_TOKENS,
  MUSE_AGENT_MAX_OUTPUT_TOKENS,
  MUSE_REPORT_MAX_OUTPUT_TOKENS,
  deepSeekThinkingBody,
  geminiThinkingBody,
  isOfficialDeepSeek,
  isOfficialGemini,
  isOfficialMuse,
  museChatThinkingBody,
  resolveOfficialDeepSeekModel,
  type DeepSeekReasoningLevel,
} from '@wyckoff/shared'
import { apiUrl, getSelfHostAuthToken } from './api-url'
import type { LLMConfig } from './chat-agent'

function llmProxyUrl(path: `/api/${string}`): string {
  return import.meta.env?.VITE_API_URL?.trim() ? apiUrl(path) : path
}

function selfHostProxyHeaders(): Record<string, string> {
  const token = getSelfHostAuthToken()
  return token ? { 'X-Selfhost-Token': token } : {}
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

type StreamProtocol = 'openai' | 'anthropic'

interface StreamRequest {
  url: string
  headers: Record<string, string>
  body: string
}

interface StreamSegment {
  text: string
  reasoning: string
  finishReason: string
}

export interface LLMStreamStatus {
  phase: 'retrying' | 'fallback'
  model: string
  attempt: number
  nextModel?: string
}

const MAX_CONTINUATION_SEGMENTS = 3
const CONTINUATION_PROMPT = '继续完成上一段回答，不要重复已经给出的内容。'
const OPENAI_REASONING_RE = /^(?:o1|o3|o4|gpt-5)/i
const ANTHROPIC_THINKING_RE = /claude-(?:sonnet-4|opus-4|3-7|3\.7)/i

interface TokenBudget {
  supportsContinuation: boolean
  initialMaxTokens: number
  ceilingMaxTokens: number
}

function resolveTokenBudget(config: LLMConfig, requestedMaxTokens?: number): TokenBudget {
  const provider = config.provider || ''
  if (isOfficialGemini(provider, config.model, config.base_url)) {
    return {
      supportsContinuation: true,
      initialMaxTokens: Math.max(requestedMaxTokens ?? 0, GEMINI_REPORT_MAX_OUTPUT_TOKENS),
      ceilingMaxTokens: GEMINI_AGENT_MAX_OUTPUT_TOKENS,
    }
  }
  if (isOfficialMuse(provider, config.model, config.base_url)) {
    return {
      supportsContinuation: true,
      initialMaxTokens: Math.max(requestedMaxTokens ?? 0, MUSE_REPORT_MAX_OUTPUT_TOKENS),
      ceilingMaxTokens: MUSE_AGENT_MAX_OUTPUT_TOKENS,
    }
  }
  if (isOfficialDeepSeek(provider, config.model, config.base_url)) {
    return {
      supportsContinuation: true,
      initialMaxTokens: Math.max(requestedMaxTokens ?? 0, DEEPSEEK_REPORT_MAX_OUTPUT_TOKENS),
      ceilingMaxTokens: DEEPSEEK_AGENT_MAX_OUTPUT_TOKENS,
    }
  }
  return {
    supportsContinuation: false,
    initialMaxTokens: requestedMaxTokens ?? 16_384,
    ceilingMaxTokens: 32_768,
  }
}

export async function streamLLMResponse(
  config: LLMConfig,
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number; signal?: AbortSignal; onDelta?: (chunk: string) => void } = {},
): Promise<string> {
  const protocol = config.protocol ?? 'openai'
  const budget = resolveTokenBudget(config, opts.maxTokens)
  const maxSegments = budget.supportsContinuation && protocol === 'openai' ? MAX_CONTINUATION_SEGMENTS : 1
  let requestMessages = [...messages]
  let result = ''

  for (let index = 0; index < maxSegments; index += 1) {
    const maxTokens = budget.supportsContinuation
      ? Math.min(budget.initialMaxTokens * (2 ** index), budget.ceilingMaxTokens)
      : budget.initialMaxTokens
    const request = buildStreamRequest(config, requestMessages, { ...opts, maxTokens }, protocol)
    const segment = await fetchStreamSegment(request, protocol, opts)
    result += segment.text
    if (segment.finishReason !== 'length') {
      if (!result.trim()) {
        const reason = segment.finishReason ? `（finish_reason=${segment.finishReason}）` : ''
        throw new Error(`模型未返回正文${reason}，请检查模型配额或降低思考深度后重试`)
      }
      return result
    }
    if (!budget.supportsContinuation) return result
    if (index + 1 >= maxSegments) {
      if (result.trim()) return result
      throw new Error(`模型连续 ${maxSegments} 段均在思考阶段耗尽输出上限，未能生成正文`)
    }
    requestMessages = segment.text
      ? appendTextContinuation(requestMessages, segment.text)
      : [...messages]
  }
  throw new Error('模型未返回完整正文')
}

async function fetchStreamSegment(
  request: StreamRequest,
  protocol: StreamProtocol,
  opts: { signal?: AbortSignal; onDelta?: (chunk: string) => void },
): Promise<StreamSegment> {
  const response = await fetch(request.url, {
    method: 'POST',
    signal: opts.signal,
    headers: request.headers,
    body: request.body,
  })
  if (!response.ok) {
    const err = await response.json().catch(() => ({}))
    throw new Error(err.error?.message || `模型请求失败 (${response.status})`)
  }
  const contentType = response.headers.get('content-type') || ''
  if (/\bapplication\/json\b/i.test(contentType)) {
    const json = await response.json().catch(() => null)
    const delta = extractStreamDelta(json, protocol)
    if (delta.text) opts.onDelta?.(delta.text)
    return {
      text: delta.text || '',
      reasoning: delta.reasoning || '',
      finishReason: delta.finishReason || 'stop',
    }
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('响应无可读流')
  return readStreamSegment(reader, protocol, opts.onDelta)
}

async function readStreamSegment(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  protocol: StreamProtocol,
  onDelta?: (chunk: string) => void,
): Promise<StreamSegment> {
  const decoder = new TextDecoder()
  const segment: StreamSegment = { text: '', reasoning: '', finishReason: '' }
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) consumeDataLine(line, protocol, segment, onDelta)
  }
  buffer += decoder.decode()
  for (const line of buffer.split('\n')) consumeDataLine(line, protocol, segment, onDelta)
  return segment
}

function appendTextContinuation(messages: ChatMessage[], text: string): ChatMessage[] {
  return [
    ...messages,
    { role: 'assistant', content: text },
    { role: 'user', content: CONTINUATION_PROMPT },
  ]
}

export async function streamLLMResponseWithFallback(
  configs: LLMConfig[],
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number; signal?: AbortSignal; onDelta?: (chunk: string) => void; onStatus?: (status: LLMStreamStatus) => void } = {},
): Promise<string> {
  let lastError: unknown = new Error('没有可用的模型配置')
  for (let index = 0; index < configs.length; index += 1) {
    const config = configs[index]
    if (!config) continue
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let emitted = false
      try {
        return await streamLLMResponse(config, messages, {
          ...opts,
          onDelta: (chunk) => { emitted = true; opts.onDelta?.(chunk) },
        })
      } catch (error) {
        lastError = error
        if (opts.signal?.aborted || emitted || !isRetryableModelError(error)) throw error
        const nextConfig = configs[index + 1]
        const canRetry = attempt < 2
        opts.onStatus?.({
          phase: canRetry ? 'retrying' : 'fallback',
          model: config.model,
          attempt,
          ...(canRetry ? {} : nextConfig ? { nextModel: nextConfig.model } : {}),
        })
        if (!canRetry && !nextConfig) throw error
        await waitForRetry(attempt, opts.signal)
        if (!canRetry) break
      }
    }
  }
  throw lastError
}

function isRetryableModelError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const match = message.match(/\((\d{3})\)/)
  const status = match ? Number(match[1]) : null
  if (status == null) return true
  return status === 408 || status === 409 || status === 429 || status >= 500
}

async function waitForRetry(attempt: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = globalThis.setTimeout(resolve, attempt * 350)
    signal?.addEventListener('abort', () => { globalThis.clearTimeout(timer); reject(signal.reason) }, { once: true })
  })
}

function mapDeepSeekLevel(raw: string | undefined, fallback?: DeepSeekReasoningLevel): DeepSeekReasoningLevel {
  const level = String(raw || '').trim().toLowerCase()
  if (level === 'off' || level === 'none') return 'off'
  if (level === 'low' || level === 'minimal') return 'low'
  if (level === 'max' || level === 'xhigh') return 'max'
  if (level === 'medium' || level === 'high') return 'high'
  return fallback || 'high'
}

function openAiReasoningBody(provider: string, model: string, level: string | undefined): Record<string, unknown> {
  if (provider !== 'openai' || !OPENAI_REASONING_RE.test(model.trim())) return {}
  const raw = String(level || 'high').trim().toLowerCase()
  const effort = raw === 'low' ? 'low' : raw === 'medium' ? 'medium' : 'high'
  return { reasoning_effort: effort }
}

function buildStreamRequest(
  config: LLMConfig,
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number },
  protocol: StreamProtocol,
): StreamRequest {
  if (protocol === 'anthropic') return buildAnthropicRequest(config, messages, opts)
  const provider = config.provider || 'deepseek'
  const officialGemini = isOfficialGemini(provider, config.model, config.base_url)
  const officialDeepSeek = isOfficialDeepSeek(provider, config.model, config.base_url)
  const officialMuse = isOfficialMuse(provider, config.model, config.base_url)
  const resolved = resolveOfficialDeepSeekModel(provider, config.model, config.base_url)
  const deepSeekLevel = mapDeepSeekLevel(config.reasoning_level, resolved.reasoningLevel)
  const openAiReasoning = openAiReasoningBody(provider, resolved.model, config.reasoning_level)
  const omitTemperature = officialDeepSeek || Object.keys(openAiReasoning).length > 0
  const maxTokens = opts.maxTokens ?? (officialGemini ? GEMINI_REPORT_MAX_OUTPUT_TOKENS : officialMuse ? MUSE_REPORT_MAX_OUTPUT_TOKENS : officialDeepSeek ? DEEPSEEK_REPORT_MAX_OUTPUT_TOKENS : 16_384)
  return {
    url: llmProxyUrl('/api/llm-proxy/chat/completions'),
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.api_key}`,
      'X-Target-URL': config.base_url,
      ...selfHostProxyHeaders(),
    },
    body: JSON.stringify({
      model: resolved.model,
      messages,
      ...(!omitTemperature ? { temperature: opts.temperature ?? 0.5 } : {}),
      ...(officialGemini ? geminiThinkingBody(config.reasoning_level || 'high', resolved.model) : {}),
      ...(officialDeepSeek ? deepSeekThinkingBody(deepSeekLevel) : {}),
      ...(officialMuse ? museChatThinkingBody(config.reasoning_level || 'high', resolved.model) : {}),
      ...openAiReasoning,
      max_tokens: maxTokens,
      stream: true,
    }),
  }
}

function anthropicThinkingBudget(level: string | undefined): number {
  const raw = String(level || 'high').trim().toLowerCase()
  if (raw === 'low') return 4096
  if (raw === 'medium') return 8192
  if (raw === 'max') return 24576
  return 16384
}

function buildAnthropicRequest(
  config: LLMConfig,
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number },
): StreamRequest {
  const system = messages.filter(item => item.role === 'system').map(item => item.content).join('\n\n')
  const chatMessages = messages.filter(item => item.role !== 'system')
  const enableThinking = ANTHROPIC_THINKING_RE.test(config.model)
  const budgetTokens = enableThinking ? anthropicThinkingBudget(config.reasoning_level) : 0
  const maxTokens = enableThinking
    ? Math.max(opts.maxTokens ?? 32_768, budgetTokens + 8192)
    : opts.maxTokens ?? 16_384
  return {
    url: llmProxyUrl('/api/llm-proxy/v1/messages'),
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.api_key,
      'anthropic-version': '2023-06-01',
      'X-Target-URL': config.base_url,
      ...selfHostProxyHeaders(),
    },
    body: JSON.stringify({
      model: config.model,
      messages: chatMessages,
      ...(system ? { system } : {}),
      ...(enableThinking
        ? { thinking: { type: 'enabled', budget_tokens: budgetTokens } }
        : { temperature: opts.temperature ?? 0.5 }),
      max_tokens: maxTokens,
      stream: true,
    }),
  }
}

function consumeDataLine(
  line: string,
  protocol: StreamProtocol,
  segment: StreamSegment,
  onDelta?: (chunk: string) => void,
): void {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return
  const payload = trimmed.slice(5).trim()
  if (!payload || payload === '[DONE]') return
  try {
    const delta = extractStreamDelta(JSON.parse(payload), protocol)
    if (delta.text) {
      segment.text += delta.text
      onDelta?.(delta.text)
    }
    if (delta.reasoning) segment.reasoning += delta.reasoning
    if (delta.finishReason) segment.finishReason = delta.finishReason
  } catch {
    return
  }
}

function extractTextFromContent(raw: unknown): string | undefined {
  if (typeof raw === 'string') return raw
  if (!Array.isArray(raw)) return undefined
  const text = raw
    .map((part) => (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string'
      ? (part as Record<string, unknown>).text as string
      : ''))
    .join('')
  return text || undefined
}

function extractStreamDelta(json: unknown, protocol: StreamProtocol): Partial<StreamSegment> {
  if (!json || typeof json !== 'object') return {}
  if (protocol === 'anthropic') return { text: extractAnthropicDelta(json as Record<string, unknown>) }
  const choices = (json as Record<string, unknown>).choices
  if (!Array.isArray(choices)) return {}
  const first = choices[0]
  if (!first || typeof first !== 'object') return {}
  const choice = first as Record<string, unknown>
  const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : undefined
  const delta = choice.delta && typeof choice.delta === 'object'
    ? (choice.delta as Record<string, unknown>)
    : choice.message && typeof choice.message === 'object'
      ? (choice.message as Record<string, unknown>)
      : null
  if (!delta) return { finishReason }
  const reasoning = typeof delta.reasoning_content === 'string'
    ? delta.reasoning_content
    : typeof delta.reasoning === 'string'
      ? delta.reasoning
      : typeof delta.thought === 'string'
        ? delta.thought
        : undefined
  return {
    text: extractTextFromContent(delta.content),
    reasoning,
    finishReason,
  }
}

function extractAnthropicDelta(json: Record<string, unknown>): string | undefined {
  if (json.type !== 'content_block_delta') return undefined
  const delta = json.delta
  if (!delta || typeof delta !== 'object') return undefined
  const text = (delta as Record<string, unknown>).text
  return typeof text === 'string' ? text : undefined
}
