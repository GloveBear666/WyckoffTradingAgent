import { normalizeGeminiChunk } from './gemini-sse-normalize'

export type ThoughtSignatureCache = Map<string, Record<string, unknown>>

export function createThoughtSignatureCache(): ThoughtSignatureCache {
  return new Map()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cacheKeyForToolCall(toolCall: Record<string, unknown>, fallbackIndex: number): string | null {
  const id = typeof toolCall.id === 'string' ? toolCall.id.trim() : ''
  if (id) return id
  const index = typeof toolCall.index === 'number' ? toolCall.index : fallbackIndex
  return `index:${index}`
}

/** 从 Gemini OpenAI 兼容 SSE chunk 提取 tool_calls.extra_content 写入缓存。 */
export function captureThoughtSignaturesFromChunk(evt: unknown, cache: ThoughtSignatureCache): void {
  if (!isRecord(evt) || !Array.isArray(evt.choices)) return

  for (const choice of evt.choices) {
    if (!isRecord(choice)) continue
    const delta = isRecord(choice.delta) ? choice.delta : null
    const message = isRecord(choice.message) ? choice.message : null
    const toolCalls = (delta?.tool_calls ?? message?.tool_calls) as unknown
    if (!Array.isArray(toolCalls)) continue

    toolCalls.forEach((toolCall, index) => {
      if (!isRecord(toolCall)) return
      const extraContent = toolCall.extra_content
      if (!isRecord(extraContent)) return
      const key = cacheKeyForToolCall(toolCall, index)
      if (!key) return
      cache.set(key, extraContent)
      if (typeof toolCall.index === 'number') {
        cache.set(`index:${toolCall.index}`, extraContent)
      }
    })
  }
}

/** 在发往 Gemini 的请求体中，为 assistant.tool_calls 补回 extra_content。 */
export function restoreThoughtSignaturesOnRequest(
  init: RequestInit | undefined,
  cache: ThoughtSignatureCache,
): RequestInit | undefined {
  if (!init?.body || typeof init.body !== 'string' || cache.size === 0) return init

  try {
    const body = JSON.parse(init.body) as Record<string, unknown>
    if (!Array.isArray(body.messages)) return init

    body.messages = body.messages.map((message) => {
      if (!isRecord(message) || message.role !== 'assistant' || !Array.isArray(message.tool_calls)) {
        return message
      }

      const toolCalls = message.tool_calls.map((toolCall, index) => {
        if (!isRecord(toolCall)) return toolCall
        const existing = toolCall.extra_content
        if (isRecord(existing) && isRecord(existing.google) && existing.google.thought_signature) {
          return toolCall
        }

        const key = cacheKeyForToolCall(toolCall, index)
        const cached = key ? cache.get(key) : undefined
        if (!cached) return toolCall
        return { ...toolCall, extra_content: cached }
      })

      return { ...message, tool_calls: toolCalls }
    })

    return { ...init, body: JSON.stringify(body) }
  } catch {
    return init
  }
}

/** Normalize Gemini OpenAI-compat SSE stream while capturing thought signatures for subsequent turns. */
export function normalizeGeminiStreamWithSignatures(
  body: ReadableStream<Uint8Array>,
  cache: ThoughtSignatureCache,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''

  const processLine = (rawLine: string): string => {
    const line = rawLine.replace(/\r$/, '')
    if (!line.startsWith('data: ')) return line
    const data = line.slice(6).trim()
    if (!data || data === '[DONE]') return line
    try {
      const normalized = normalizeGeminiChunk(JSON.parse(data))
      captureThoughtSignaturesFromChunk(normalized, cache)
      return `data: ${JSON.stringify(normalized)}`
    } catch {
      return line
    }
  }

  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) controller.enqueue(encoder.encode(`${processLine(line)}\n`))
    },
    flush(controller) {
      buffer += decoder.decode()
      if (!buffer) return
      for (const line of buffer.split('\n')) {
        if (line) controller.enqueue(encoder.encode(`${processLine(line)}\n`))
      }
    },
  }))
}
