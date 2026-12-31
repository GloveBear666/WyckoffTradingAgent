import { describe, expect, it } from 'vitest'
import type { UIMessageChunk } from 'ai'
import {
  createStreamProgressTracker,
  withToolTimeout,
  type StreamRunEventPayload,
  type StreamStageProgressPayload,
} from './chat-progress'

describe('createStreamProgressTracker', () => {
  it('emits localized stages, tool sources, execution durations, and error details', () => {
    let clock = 1_000
    const stages: StreamStageProgressPayload[] = []
    const events: StreamRunEventPayload[] = []
    const tracker = createStreamProgressTracker({
      model: 'gemini-2.5-pro',
      now: () => clock,
      onStage: (stage) => stages.push(stage),
      onEvent: (event) => events.push(event),
    })

    tracker.handleChunk({ type: 'reasoning-start', id: 'r1' } as UIMessageChunk)
    clock = 1_200
    tracker.handleChunk({ type: 'tool-input-start', toolCallId: 'call_1', toolName: 'query_recommendations' } as UIMessageChunk)
    clock = 1_500
    tracker.handleChunk({ type: 'tool-input-available', toolCallId: 'call_1', toolName: 'query_recommendations', input: { limit: 10 } } as UIMessageChunk)
    clock = 1_850
    tracker.handleChunk({ type: 'tool-output-error', toolCallId: 'call_1', errorText: 'boom: in is not a function' } as UIMessageChunk)
    clock = 2_000
    tracker.handleChunk({ type: 'text-start', id: 't1' } as UIMessageChunk)

    expect(stages.map((s) => ({ phase: s.phase, message: s.message, source: s.source }))).toEqual([
      { phase: 'reasoning', message: '模型深度思考中', source: undefined },
      { phase: 'tool_input', message: '准备参数 · 威科夫形态复盘', source: '历史复盘库' },
      { phase: 'tool_exec', message: '执行 · 威科夫形态复盘', source: '历史复盘库' },
      { phase: 'thinking', message: '工具调用失败，等待模型继续处理', source: undefined },
      { phase: 'writing', message: '正在生成结论', source: undefined },
    ])

    expect(events).toEqual([
      { type: 'reasoning_started', label: '模型深度思考中' },
      { type: 'tool_started', label: '准备 威科夫形态复盘', toolName: 'query_recommendations', toolCallId: 'call_1' },
      {
        type: 'tool_failed',
        label: '威科夫形态复盘 失败',
        toolName: 'query_recommendations',
        toolCallId: 'call_1',
        durationMs: 350,
        errorMessage: 'boom: in is not a function',
      },
      { type: 'answer_started', label: '开始生成结论' },
    ])
  })

  it('tracks completed tool duration from tool-input-available', () => {
    let clock = 500
    const events: StreamRunEventPayload[] = []
    const tracker = createStreamProgressTracker({
      model: 'gpt-5',
      now: () => clock,
      onStage: () => undefined,
      onEvent: (event) => events.push(event),
    })

    tracker.handleChunk({ type: 'tool-input-available', toolCallId: 'c2', toolName: 'intraday_analysis', input: { code: 'NVDA' } } as UIMessageChunk)
    clock = 2_700
    tracker.handleChunk({ type: 'tool-output-available', toolCallId: 'c2', output: 'ok' } as UIMessageChunk)

    expect(events).toEqual([
      {
        type: 'tool_completed',
        label: '盘中分析 完成',
        toolName: 'intraday_analysis',
        toolCallId: 'c2',
        durationMs: 2_200,
      },
    ])
  })
})

describe('withToolTimeout', () => {
  it('resolves before timeout and rejects with a localized timeout error after deadline', async () => {
    await expect(withToolTimeout('view_portfolio', 500, async () => 'ok')).resolves.toBe('ok')
    await expect(
      withToolTimeout('query_recommendations', 20, () => new Promise(() => undefined)),
    ).rejects.toThrow('威科夫形态复盘 超过 0s 未响应，已自动中止')
  })
})
