import { getToolDisplayLabel, toolExecutionSource } from '@wyckoff/shared'
import type { UIMessageChunk } from 'ai'

export type StreamStagePhase = 'thinking' | 'reasoning' | 'tool_input' | 'tool_exec' | 'writing'

export interface StreamStageProgressPayload {
  stage: 'model'
  state: 'started' | 'completed'
  phase?: StreamStagePhase
  message?: string
  toolName?: string
  source?: string
  startedAt?: number
  success?: boolean
  model: string
}

export interface StreamRunEventPayload {
  type: string
  label: string
  toolName?: string
  toolCallId?: string
  durationMs?: number
  errorMessage?: string
}

export interface StreamProgressTracker {
  handleChunk: (chunk: UIMessageChunk) => void
}

interface TrackerState {
  now: () => number
  toolNames: Map<string, string>
  toolStartedAt: Map<string, number>
  startStage: (phase: StreamStagePhase, message: string, extra?: { toolName?: string; source?: string }) => void
  onEvent: (event: StreamRunEventPayload) => void
}

function truncateError(raw: unknown): string | undefined {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, 200) : undefined
}

function settleTool(state: TrackerState, toolCallId: string, fallbackToolName?: string) {
  const toolName = fallbackToolName || state.toolNames.get(toolCallId)
  const started = state.toolStartedAt.get(toolCallId)
  state.toolNames.delete(toolCallId)
  state.toolStartedAt.delete(toolCallId)
  return {
    toolName,
    label: toolName ? getToolDisplayLabel(toolName) : '工具',
    durationMs: started == null ? undefined : Math.max(0, state.now() - started),
  }
}

function handleProgressChunk(state: TrackerState, chunk: UIMessageChunk): void {
  if (chunk.type === 'reasoning-start') {
    state.startStage('reasoning', '模型深度思考中')
    state.onEvent({ type: 'reasoning_started', label: '模型深度思考中' })
    return
  }
  if (chunk.type === 'tool-input-start' || chunk.type === 'tool-input-available') {
    state.toolNames.set(chunk.toolCallId, chunk.toolName)
    state.toolStartedAt.set(chunk.toolCallId, state.now())
    const label = getToolDisplayLabel(chunk.toolName)
    const source = toolExecutionSource(chunk.toolName) ?? undefined
    const isExec = chunk.type === 'tool-input-available'
    state.startStage(isExec ? 'tool_exec' : 'tool_input', `${isExec ? '执行' : '准备参数'} · ${label}`, {
      toolName: chunk.toolName,
      source,
    })
    if (!isExec) {
      state.onEvent({ type: 'tool_started', label: `准备 ${label}`, toolName: chunk.toolName, toolCallId: chunk.toolCallId })
    }
    return
  }
  if (chunk.type === 'tool-input-error' || chunk.type === 'tool-output-error') {
    const done = settleTool(state, chunk.toolCallId, chunk.type === 'tool-input-error' ? chunk.toolName : undefined)
    const isInputError = chunk.type === 'tool-input-error'
    state.startStage('thinking', isInputError ? '工具参数异常，等待模型继续处理' : '工具调用失败，等待模型继续处理')
    state.onEvent({
      type: 'tool_failed',
      label: isInputError ? `${done.label} 参数异常` : `${done.label} 失败`,
      toolName: done.toolName,
      toolCallId: chunk.toolCallId,
      durationMs: done.durationMs,
      errorMessage: truncateError(chunk.errorText),
    })
    return
  }
  if (chunk.type === 'tool-output-available') {
    const done = settleTool(state, chunk.toolCallId)
    state.startStage('thinking', '等待模型汇总结果')
    state.onEvent({ type: 'tool_completed', label: `${done.label} 完成`, toolName: done.toolName, toolCallId: chunk.toolCallId, durationMs: done.durationMs })
    return
  }
  if (chunk.type === 'text-start') {
    state.startStage('writing', '正在生成结论')
    state.onEvent({ type: 'answer_started', label: '开始生成结论' })
  }
}

export function createStreamProgressTracker(opts: {
  model: string
  now?: () => number
  onStage: (progress: StreamStageProgressPayload) => void
  onEvent: (event: StreamRunEventPayload) => void
}): StreamProgressTracker {
  const now = opts.now ?? Date.now
  const state: TrackerState = {
    now,
    toolNames: new Map<string, string>(),
    toolStartedAt: new Map<string, number>(),
    onEvent: opts.onEvent,
    startStage: (phase, message, extra) => {
      opts.onStage({
        stage: 'model',
        state: 'started',
        phase,
        message,
        toolName: extra?.toolName,
        source: extra?.source,
        startedAt: now(),
        model: opts.model,
      })
    },
  }
  return { handleChunk: (chunk) => handleProgressChunk(state, chunk) }
}

export async function withToolTimeout<T>(toolName: string, timeoutMs: number, run: () => Promise<T>): Promise<T> {
  const label = getToolDisplayLabel(toolName)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} 超过 ${Math.round(timeoutMs / 1000)}s 未响应，已自动中止`))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
