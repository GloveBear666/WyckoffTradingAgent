import { describe, expect, it } from 'vitest'
import { formatElapsedMs, localizeRunEventLabel, toolExecutionSource } from '@wyckoff/shared'
import {
  buildAssistantRenderItems,
  isRunningTool,
  toolDurationsFromEvents,
  toolStateLabel,
} from '@/features/reading-room/tool-rendering-model'
import type { MessagePart, ToolPart } from '@/features/reading-room/messages'

const t = (key: string) => ({
  'chat.awaitingApproval': '等待确认',
  'chat.denied': '已取消',
  'chat.toolDone': '完成',
  'chat.toolFailed': '失败',
  'chat.toolPreparingInput': '准备参数',
  'chat.toolRunning': '执行中',
}[key] || key)

describe('reading room progress rendering model', () => {
  it('preserves reasoning parts in render items', () => {
    const parts = [
      { type: 'reasoning', text: '先检查趋势与成交量。', state: 'streaming' },
      { type: 'tool-query_recommendations', toolCallId: 'call_1', state: 'output-error', errorText: 'boom' },
      { type: 'text', text: '结论如下。' },
    ] as MessagePart[]

    const items = buildAssistantRenderItems(parts)
    expect(items.map((item) => item.type)).toEqual(['reasoning', 'tool-group', 'text'])
    expect(items[0]).toMatchObject({ type: 'reasoning', content: '先检查趋势与成交量。', streaming: true })
  })

  it('distinguishes input streaming, execution, approval, and failure states', () => {
    const streaming = { type: 'tool-query_recommendations', toolCallId: 'c1', state: 'input-streaming', input: {} } as ToolPart
    const executing = { type: 'tool-query_recommendations', toolCallId: 'c2', state: 'input-available', input: {} } as ToolPart
    const approval = {
      type: 'tool-execute_portfolio_update',
      toolCallId: 'c3',
      state: 'approval-requested',
      input: {},
      approval: { id: 'app_1' },
    } as ToolPart
    const failed = {
      type: 'tool-query_recommendations',
      toolCallId: 'c4',
      state: 'output-error',
      input: {},
      errorText: 'boom',
    } as ToolPart

    expect(isRunningTool(streaming)).toBe(true)
    expect(isRunningTool(executing)).toBe(true)
    expect(isRunningTool(approval)).toBe(false)
    expect(isRunningTool(failed)).toBe(false)

    expect(toolStateLabel(streaming, t)).toBe('准备参数')
    expect(toolStateLabel(executing, t)).toBe('执行中')
    expect(toolStateLabel(approval, t)).toBe('等待确认')
    expect(toolStateLabel(failed, t)).toBe('失败')
  })

  it('maps tool durations, sources, elapsed labels, and legacy run event labels', () => {
    expect(toolDurationsFromEvents([
      { runId: 'r1', sequence: 1, type: 'tool_started', label: '准备 威科夫形态复盘', toolCallId: 'c1', timestamp: '2026-01-01T00:00:00Z' },
      { runId: 'r1', sequence: 2, type: 'tool_failed', label: '威科夫形态复盘 失败', toolCallId: 'c1', durationMs: 320, timestamp: '2026-01-01T00:00:00Z' },
    ])).toEqual({ c1: 320 })

    expect(toolExecutionSource('query_recommendations')).toBe('历史复盘库')
    expect(localizeRunEventLabel('读取 query_recommendations')).toBe('读取 威科夫形态复盘')
    expect(formatElapsedMs(320)).toBe('0.3s')
    expect(formatElapsedMs(15_400)).toBe('15s')
    expect(formatElapsedMs(75_000)).toBe('1m 15s')
  })
})
