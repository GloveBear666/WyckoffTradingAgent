import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'ai'
import {
  collectRunningConversationIds,
  dequeueConversationMessage,
  enqueueConversationMessage,
  hasPendingToolApproval,
  isChatStatusLoading,
} from '@/features/reading-room/chat-state'

describe('hasPendingToolApproval', () => {
  it('detects approval-requested tool parts', () => {
    const messages = [
      {
        id: 'm1',
        role: 'assistant',
        parts: [{ type: 'tool-execute_portfolio_update', state: 'approval-requested', toolCallId: 't1' }],
      },
    ] as unknown as UIMessage[]
    expect(hasPendingToolApproval(messages)).toBe(true)
  })

  it('returns false when no approval is pending', () => {
    const messages = [
      {
        id: 'm1',
        role: 'assistant',
        parts: [{ type: 'tool-market_overview', state: 'output-available', toolCallId: 't1' }],
      },
    ] as unknown as UIMessage[]
    expect(hasPendingToolApproval(messages)).toBe(false)
  })
})

describe('multi-conversation chat helpers', () => {
  it('treats submitted and streaming as loading and tracks running conversation ids', () => {
    expect(isChatStatusLoading('submitted')).toBe(true)
    expect(isChatStatusLoading('streaming')).toBe(true)
    expect(isChatStatusLoading('ready')).toBe(false)
    expect(isChatStatusLoading('error')).toBe(false)
    expect(isChatStatusLoading(undefined)).toBe(false)

    const running = collectRunningConversationIds({
      a: 'streaming',
      b: 'ready',
      c: 'submitted',
      d: 'error',
    })
    expect([...running]).toEqual(['a', 'c'])
  })

  it('isolates queued messages per conversation and enforces the per-conversation limit', () => {
    let queues = {}
    for (let index = 0; index < 5; index += 1) {
      const result = enqueueConversationMessage(queues, 'conv-a', `a-${index}`)
      expect(result.ok).toBe(true)
      queues = result.queues
    }
    expect(enqueueConversationMessage(queues, 'conv-a', 'overflow').ok).toBe(false)

    const b = enqueueConversationMessage(queues, 'conv-b', 'b-0')
    expect(b.ok).toBe(true)
    queues = b.queues

    const dequeuedA = dequeueConversationMessage(queues, 'conv-a')
    expect(dequeuedA.item?.text).toBe('a-0')
    expect(dequeuedA.queues['conv-a']).toHaveLength(4)
    expect(dequeuedA.queues['conv-b']).toHaveLength(1)

    const dequeuedB = dequeueConversationMessage(dequeuedA.queues, 'conv-b')
    expect(dequeuedB.item?.text).toBe('b-0')
    expect('conv-b' in dequeuedB.queues).toBe(false)
  })
})
