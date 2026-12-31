import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type RefObject,
  type SetStateAction,
} from 'react'
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type ChatStatus,
  type UIMessage,
} from 'ai'
import { Chat, type useChat } from '@ai-sdk/react'
import { apiUrl } from '@/lib/api-url'
import type { TranslationKey } from '@/lib/preferences'
import { useAgentRunSocket } from './agent-run-socket'
import {
  cancelAgentRun,
  expiredAgentRun,
  collectSandboxRunTools,
  fetchAgentRun,
  isAgentRunTerminal,
  type AgentRunRecord,
  type SandboxRunTool,
} from './agent-runs'
import { replaceConversationToolOutput, type ReadingRoomConversations } from './conversations'
import { appendRunEvent, clearRunCheckpoint, finishRun, readRunCheckpoint } from './run-ledger'
import { scrollToMessage } from './run-records'
import { mergeLlmUsageMetrics, type LlmUsageMetrics } from '@wyckoff/shared'
import type { ChatConfig, ChatRunEvent, ChatRunStatus, MarketWatchSnapshot, QueuedMessage, ReadingRoomTab, RunCheckpoint, StageProgressStatus, WatchItem } from './types'
import { writeBooleanStorage } from './utils'

export const CONVERSATION_SIDEBAR_STORAGE_KEY = 'wyckoff:reading-room-sidebar-collapsed-v1'

const MAX_QUEUED_MESSAGES = 5

export type ReadingRoomChat = ReturnType<typeof useChat<UIMessage>>

export interface AgentRunController {
  records: Record<string, AgentRunRecord>
  cancel: (runId: string) => Promise<void>
}

interface ManagedChatEntry {
  chat: Chat<UIMessage>
  unsubscribe: () => void
}

interface ChatSessionRefs {
  token: string | undefined
  watchlist: Pick<WatchItem, 'code' | 'name'>[]
  marketWatch: MarketWatchSnapshot | null
  t: (key: TranslationKey) => string
  setMarketWatch: (value: MarketWatchSnapshot) => void
  updateMessages: (conversationId: string, messages: UIMessage[]) => void
}

interface ChatSessionCallbacks {
  onStatus: (conversationId: string, status: ChatStatus) => void
  onModelStatus: (conversationId: string, value: ChatRunStatus | null) => void
  onLlmUsage: (conversationId: string, value: LlmUsageMetrics | null) => void
  onLocalError: (conversationId: string, value: string) => void
  onRunCheckpoint: (conversationId: string, value: RunCheckpoint | null) => void
}

interface ReadingRoomChatsArgs {
  conversations: ReadingRoomConversations
  token: string | undefined
  configured: boolean
  t: (key: TranslationKey) => string
  watchlist: Pick<WatchItem, 'code' | 'name'>[]
  marketWatch: MarketWatchSnapshot | null
  setMarketWatch: (value: MarketWatchSnapshot) => void
}

export interface ReadingRoomChatSessions {
  activeChat: Chat<UIMessage>
  runningIds: ReadonlySet<string>
  activeQueue: QueuedMessage[]
  activeModelStatus: ChatRunStatus | null
  activeLlmUsage: LlmUsageMetrics | null
  activeLocalError: string
  activeRunCheckpoint: RunCheckpoint | null
  ensureChat: (conversationId: string, initialMessages?: UIMessage[]) => Chat<UIMessage>
  stopConversation: (conversationId: string) => void
  disposeConversation: (conversationId: string) => void
  setLocalErrorFor: (conversationId: string, message: string) => void
  clearRunCheckpointFor: (conversationId: string) => void
  enqueueFor: (conversationId: string, text: string) => void
  clearQueueFor: (conversationId: string) => void
  updateChatMessages: (conversationId: string, updater: (messages: UIMessage[]) => UIMessage[]) => void
}

type ConversationSandboxRunTool = SandboxRunTool & { conversationId: string }

interface SubmitHandlerArgs {
  conversationId: string
  chat: ReadingRoomChat
  config: ChatConfig
  input: string
  loading: boolean
  sessions: ReadingRoomChatSessions
  token: string | undefined
  t: (key: TranslationKey) => string
  setActiveTab: (value: ReadingRoomTab) => void
  setInput: Dispatch<SetStateAction<string>>
}

interface ReadingRoomActionArgs {
  config: ChatConfig
  conversations: ReadingRoomConversations
  sessions: ReadingRoomChatSessions
  scrollRef: RefObject<HTMLDivElement | null>
  token: string | undefined
  t: (key: TranslationKey) => string
  setActiveTab: (value: ReadingRoomTab) => void
  setInput: Dispatch<SetStateAction<string>>
  setSidebarCollapsed: Dispatch<SetStateAction<boolean>>
}

export function isChatStatusLoading(status: ChatStatus | undefined): boolean {
  return status === 'submitted' || status === 'streaming'
}

export function collectRunningConversationIds(statuses: Record<string, ChatStatus>): Set<string> {
  const running = new Set<string>()
  for (const [id, status] of Object.entries(statuses)) {
    if (isChatStatusLoading(status)) running.add(id)
  }
  return running
}

export function enqueueConversationMessage(
  queues: Record<string, QueuedMessage[]>,
  conversationId: string,
  text: string,
  limit = MAX_QUEUED_MESSAGES,
): { queues: Record<string, QueuedMessage[]>; ok: boolean } {
  const current = queues[conversationId] ?? []
  if (current.length >= limit) return { queues, ok: false }
  const next = [...current, { id: createQueuedMessageId(), text }]
  return { queues: { ...queues, [conversationId]: next }, ok: true }
}

export function dequeueConversationMessage(
  queues: Record<string, QueuedMessage[]>,
  conversationId: string,
): { queues: Record<string, QueuedMessage[]>; item: QueuedMessage | null } {
  const current = queues[conversationId]
  const item = current?.[0] ?? null
  if (!item) return { queues, item: null }
  const rest = current!.slice(1)
  if (rest.length > 0) return { queues: { ...queues, [conversationId]: rest }, item }
  const next = { ...queues }
  delete next[conversationId]
  return { queues: next, item }
}

export function useSubmitHandler(args: SubmitHandlerArgs) {
  const { conversationId, chat, config, input, loading, sessions, token, t, setActiveTab, setInput } = args
  const submitText = useCallback((rawText: string) => {
    const text = rawText.trim()
    if (!text || !conversationId) return
    if (!token) { sessions.setLocalErrorFor(conversationId, t('chat.requestFailed')); return }
    if (!config.configured) { sessions.setLocalErrorFor(conversationId, config.error || t('chat.configureLLM')); return }
    setActiveTab('chat')
    setInput('')
    sessions.setLocalErrorFor(conversationId, '')
    chat.clearError()
    if (loading) {
      sessions.enqueueFor(conversationId, text)
      return
    }
    void chat.sendMessage({ text }).catch((error: unknown) => {
      sessions.setLocalErrorFor(conversationId, normalizeClientError(error, t))
    })
  }, [chat, config.configured, config.error, conversationId, loading, sessions, setActiveTab, setInput, t, token])

  return useCallback((e: FormEvent) => {
    e.preventDefault()
    submitText(input)
  }, [input, submitText])
}

export function useReadingRoomActions(args: ReadingRoomActionArgs) {
  const {
    config, conversations, sessions, scrollRef, token, t,
    setActiveTab, setInput, setSidebarCollapsed,
  } = args

  const selectConversation = useCallback((id: string) => {
    setInput('')
    setActiveTab('chat')
    conversations.select(id)
  }, [conversations, setActiveTab, setInput])

  const removeConversation = useCallback((id: string) => {
    // Only stop the deleted conversation so concurrent runs keep streaming.
    sessions.disposeConversation(id)
    setInput('')
    setActiveTab('chat')
    conversations.remove(id)
  }, [conversations, sessions, setActiveTab, setInput])

  const renameConversation = useCallback((id: string, title: string) => conversations.rename(id, title), [conversations])
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((value) => {
      const next = !value
      writeBooleanStorage(CONVERSATION_SIDEBAR_STORAGE_KEY, next)
      return next
    })
  }, [setSidebarCollapsed])

  const openRunRecord = useCallback((messageId: string) => {
    setActiveTab('chat')
    window.setTimeout(() => scrollToMessage(scrollRef.current, messageId), 0)
  }, [scrollRef, setActiveTab])

  const startNewConversation = useStartNewConversation({
    config, conversations, sessions, token, t, setActiveTab, setInput,
  })
  return { openRunRecord, removeConversation, renameConversation, selectConversation, startNewConversation, toggleSidebar }
}

function useStartNewConversation(args: Omit<ReadingRoomActionArgs, 'scrollRef' | 'setSidebarCollapsed'>) {
  const { config, conversations, sessions, token, t, setActiveTab, setInput } = args
  return useCallback((rawText?: string) => {
    const text = typeof rawText === 'string' ? rawText.trim() : ''
    if (text && !token) {
      if (conversations.activeId) sessions.setLocalErrorFor(conversations.activeId, t('chat.requestFailed'))
      return
    }
    if (text && !config.configured) {
      if (conversations.activeId) sessions.setLocalErrorFor(conversations.activeId, config.error || t('chat.configureLLM'))
      return
    }
    // Start a fresh Chat instance for the new conversation without stopping running ones.
    const created = conversations.create(sessions.runningIds)
    const targetChat = sessions.ensureChat(created.id, [])
    setInput('')
    setActiveTab('chat')
    sessions.setLocalErrorFor(created.id, '')
    targetChat.clearError()
    if (text) {
      void targetChat.sendMessage({ text }).catch((error: unknown) => {
        sessions.setLocalErrorFor(created.id, normalizeClientError(error, t))
      })
    }
  }, [config.configured, config.error, conversations, sessions, setActiveTab, setInput, t, token])
}

function useChatSessionMaps() {
  const [statuses, setStatuses] = useState<Record<string, ChatStatus>>({})
  const [modelStatuses, setModelStatuses] = useState<Record<string, ChatRunStatus | null>>({})
  const [llmUsages, setLlmUsages] = useState<Record<string, LlmUsageMetrics | null>>({})
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({})
  const [runCheckpoints, setRunCheckpoints] = useState<Record<string, RunCheckpoint | null>>({})
  const [queues, setQueues] = useState<Record<string, QueuedMessage[]>>({})

  const callbacks = useMemo<ChatSessionCallbacks>(() => ({
    onStatus: (id, status) => setStatuses((curr) => curr[id] === status ? curr : { ...curr, [id]: status }),
    onModelStatus: (id, value) => setModelStatuses((curr) => curr[id] === value ? curr : { ...curr, [id]: value }),
    onLlmUsage: (id, value) => setLlmUsages((curr) => ({ ...curr, [id]: value })),
    onLocalError: (id, value) => setLocalErrors((curr) => curr[id] === value ? curr : { ...curr, [id]: value }),
    onRunCheckpoint: (id, value) => setRunCheckpoints((curr) => ({ ...curr, [id]: value })),
  }), [])

  const dropConversationState = useCallback((conversationId: string) => {
    setStatuses((curr) => omitKey(curr, conversationId))
    setModelStatuses((curr) => omitKey(curr, conversationId))
    setLlmUsages((curr) => omitKey(curr, conversationId))
    setLocalErrors((curr) => omitKey(curr, conversationId))
    setRunCheckpoints((curr) => omitKey(curr, conversationId))
    setQueues((curr) => omitKey(curr, conversationId))
  }, [])

  return {
    statuses, modelStatuses, llmUsages, localErrors, runCheckpoints, queues,
    setStatuses, setModelStatuses, setLlmUsages, setLocalErrors, setRunCheckpoints, setQueues,
    callbacks, dropConversationState,
  }
}

function useChatQueueActions(callbacks: ChatSessionCallbacks, setQueues: Dispatch<SetStateAction<Record<string, QueuedMessage[]>>>) {
  const setLocalErrorFor = useCallback((conversationId: string, message: string) => {
    if (conversationId) callbacks.onLocalError(conversationId, message)
  }, [callbacks])
  const clearRunCheckpointFor = useCallback((conversationId: string) => {
    if (!conversationId) return
    clearRunCheckpoint(conversationId)
    callbacks.onRunCheckpoint(conversationId, null)
  }, [callbacks])
  const enqueueFor = useCallback((conversationId: string, text: string, onQueueFull: () => void) => {
    if (!conversationId) return
    setQueues((curr) => {
      const result = enqueueConversationMessage(curr, conversationId, text)
      if (!result.ok) onQueueFull()
      return result.queues
    })
  }, [setQueues])
  const clearQueueFor = useCallback((conversationId: string) => {
    if (conversationId) setQueues((curr) => omitKey(curr, conversationId))
  }, [setQueues])
  return { setLocalErrorFor, clearRunCheckpointFor, enqueueFor, clearQueueFor }
}

export function useReadingRoomChats(args: ReadingRoomChatsArgs): ReadingRoomChatSessions {
  const { conversations, token, configured, t, watchlist, marketWatch, setMarketWatch } = args
  const { activeId, storageKey, items } = conversations
  const poolRef = useRef<Map<string, ManagedChatEntry>>(new Map())
  const usagePartsRef = useRef<Map<string, LlmUsageMetrics[]>>(new Map())
  const dispatchingRef = useRef<Set<string>>(new Set())
  const refs = useRef<ChatSessionRefs>({ token, watchlist, marketWatch, t, setMarketWatch, updateMessages: conversations.updateMessages })
  useEffect(() => {
    refs.current = { token, watchlist, marketWatch, t, setMarketWatch, updateMessages: conversations.updateMessages }
  })

  const state = useChatSessionMaps()
  const { callbacks, dropConversationState, setQueues, statuses, queues, modelStatuses, llmUsages, localErrors, runCheckpoints } = state
  const { setLocalErrorFor, clearRunCheckpointFor, enqueueFor: enqueueRaw, clearQueueFor } = useChatQueueActions(callbacks, setQueues)
  const transport = useMemo(() => buildChatTransport(refs), [])
  const [fallbackChat] = useState(() => new Chat<UIMessage>({ id: '__pending__', transport }))

  const ensureChat = useCallback((conversationId: string, initialMessages: UIMessage[] = []): Chat<UIMessage> => {
    const existing = poolRef.current.get(conversationId)
    if (existing) return existing.chat
    const entry = createManagedChat(conversationId, initialMessages, transport, refs, usagePartsRef, callbacks)
    poolRef.current.set(conversationId, entry)
    return entry.chat
  }, [callbacks, transport])

  const disposeConversation = useCallback((conversationId: string) => {
    const entry = poolRef.current.get(conversationId)
    if (entry) { entry.unsubscribe(); void entry.chat.stop(); poolRef.current.delete(conversationId) }
    usagePartsRef.current.delete(conversationId)
    dispatchingRef.current.delete(conversationId)
    dropConversationState(conversationId)
  }, [dropConversationState])

  const stopConversation = useCallback((conversationId: string) => {
    const entry = poolRef.current.get(conversationId)
    if (!entry) return
    void entry.chat.stop()
    callbacks.onModelStatus(conversationId, null)
    usagePartsRef.current.delete(conversationId)
    refs.current.updateMessages(conversationId, entry.chat.messages)
    callbacks.onRunCheckpoint(conversationId, finishRun(conversationId, 'interrupted'))
  }, [callbacks])

  const enqueueFor = useCallback((conversationId: string, text: string) => {
    enqueueRaw(conversationId, text, () => callbacks.onLocalError(conversationId, refs.current.t('chat.queueFull')))
  }, [callbacks, enqueueRaw])

  const updateChatMessages = useCallback((conversationId: string, updater: (messages: UIMessage[]) => UIMessage[]) => {
    const entry = poolRef.current.get(conversationId)
    if (!entry) return
    const next = updater(entry.chat.messages)
    if (next !== entry.chat.messages) entry.chat.messages = next
  }, [])

  useSessionLifecycleEffects({
    storageKey, items, activeId, poolRef, usagePartsRef, dispatchingRef,
    setStatuses: state.setStatuses, setModelStatuses: state.setModelStatuses, setLlmUsages: state.setLlmUsages,
    setLocalErrors: state.setLocalErrors, setRunCheckpoints: state.setRunCheckpoints, setQueues, disposeConversation,
  })
  useQueueDrainEffect({ queues, statuses, token, configured, poolRef, dispatchingRef, refs, setQueues, callbacks })

  const runningIds = useMemo(() => collectRunningConversationIds(statuses), [statuses])
  const activeChat = activeId ? ensureChat(activeId, items.find((item) => item.id === activeId)?.messages ?? []) : fallbackChat

  return useMemo(() => ({
    activeChat, runningIds,
    activeQueue: activeId ? (queues[activeId] ?? []) : [],
    activeModelStatus: activeId ? (modelStatuses[activeId] ?? null) : null,
    activeLlmUsage: activeId ? (llmUsages[activeId] ?? null) : null,
    activeLocalError: activeId ? (localErrors[activeId] ?? '') : '',
    activeRunCheckpoint: activeId ? (runCheckpoints[activeId] ?? null) : null,
    ensureChat, stopConversation, disposeConversation, setLocalErrorFor,
    clearRunCheckpointFor, enqueueFor, clearQueueFor, updateChatMessages,
  }), [
    activeChat, activeId, clearQueueFor, clearRunCheckpointFor, disposeConversation, ensureChat,
    enqueueFor, llmUsages, localErrors, modelStatuses, queues, runCheckpoints, runningIds,
    setLocalErrorFor, stopConversation, updateChatMessages,
  ])
}

function useSessionLifecycleEffects(args: {
  storageKey: string
  items: ReadingRoomConversations['items']
  activeId: string
  poolRef: RefObject<Map<string, ManagedChatEntry>>
  usagePartsRef: RefObject<Map<string, LlmUsageMetrics[]>>
  dispatchingRef: RefObject<Set<string>>
  setStatuses: Dispatch<SetStateAction<Record<string, ChatStatus>>>
  setModelStatuses: Dispatch<SetStateAction<Record<string, ChatRunStatus | null>>>
  setLlmUsages: Dispatch<SetStateAction<Record<string, LlmUsageMetrics | null>>>
  setLocalErrors: Dispatch<SetStateAction<Record<string, string>>>
  setRunCheckpoints: Dispatch<SetStateAction<Record<string, RunCheckpoint | null>>>
  setQueues: Dispatch<SetStateAction<Record<string, QueuedMessage[]>>>
  disposeConversation: (conversationId: string) => void
}) {
  const {
    storageKey, items, activeId, poolRef, usagePartsRef, dispatchingRef,
    setStatuses, setModelStatuses, setLlmUsages, setLocalErrors, setRunCheckpoints, setQueues,
    disposeConversation,
  } = args

  useEffect(() => {
    const pool = poolRef.current
    const usageParts = usagePartsRef.current
    const dispatching = dispatchingRef.current
    return () => {
      for (const entry of pool.values()) {
        entry.unsubscribe()
        void entry.chat.stop()
      }
      pool.clear()
      usageParts.clear()
      dispatching.clear()
      setStatuses({})
      setModelStatuses({})
      setLlmUsages({})
      setLocalErrors({})
      setRunCheckpoints({})
      setQueues({})
    }
  }, [dispatchingRef, poolRef, setLlmUsages, setLocalErrors, setModelStatuses, setQueues, setRunCheckpoints, setStatuses, storageKey, usagePartsRef])

  useEffect(() => {
    const liveIds = new Set(items.map((item) => item.id))
    for (const [id, entry] of poolRef.current.entries()) {
      if (!liveIds.has(id) && !isChatStatusLoading(entry.chat.status)) disposeConversation(id)
    }
  }, [disposeConversation, items, poolRef])

  useEffect(() => {
    if (!activeId) return
    setRunCheckpoints((curr) => activeId in curr ? curr : { ...curr, [activeId]: readRunCheckpoint(activeId) })
  }, [activeId, setRunCheckpoints])
}

function useQueueDrainEffect(args: {
  queues: Record<string, QueuedMessage[]>
  statuses: Record<string, ChatStatus>
  token: string | undefined
  configured: boolean
  poolRef: RefObject<Map<string, ManagedChatEntry>>
  dispatchingRef: RefObject<Set<string>>
  refs: RefObject<ChatSessionRefs>
  setQueues: Dispatch<SetStateAction<Record<string, QueuedMessage[]>>>
  callbacks: ChatSessionCallbacks
}) {
  const { queues, statuses, token, configured, poolRef, dispatchingRef, refs, setQueues, callbacks } = args
  useEffect(() => {
    if (!token || !configured) return
    for (const [conversationId, items] of Object.entries(queues)) {
      const next = items[0]
      if (!next || dispatchingRef.current.has(conversationId)) continue
      const status = statuses[conversationId]
      // Wait for ready so queued messages neither interrupt streaming nor retry-loop after errors.
      if (status !== undefined && status !== 'ready') continue
      const entry = poolRef.current.get(conversationId)
      if (!entry || entry.chat.status !== 'ready' || hasPendingToolApproval(entry.chat.messages)) continue
      dispatchingRef.current.add(conversationId)
      setQueues((curr) => dequeueConversationMessage(curr, conversationId).queues)
      callbacks.onLocalError(conversationId, '')
      entry.chat.clearError()
      void entry.chat.sendMessage({ text: next.text })
        .catch((error: unknown) => callbacks.onLocalError(conversationId, normalizeClientError(error, refs.current.t)))
        .finally(() => { dispatchingRef.current.delete(conversationId) })
    }
  }, [callbacks, configured, dispatchingRef, poolRef, queues, refs, setQueues, statuses, token])
}

function createManagedChat(
  conversationId: string,
  initialMessages: UIMessage[],
  transport: DefaultChatTransport<UIMessage>,
  refs: RefObject<ChatSessionRefs>,
  usagePartsRef: RefObject<Map<string, LlmUsageMetrics[]>>,
  callbacks: ChatSessionCallbacks,
): ManagedChatEntry {
  const chat = new Chat<UIMessage>({
    id: conversationId,
    messages: initialMessages,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onData: (part) => handleChatDataPart(conversationId, part, refs, usagePartsRef, callbacks),
    onFinish: () => {
      callbacks.onModelStatus(conversationId, null)
      usagePartsRef.current.delete(conversationId)
      refs.current.updateMessages(conversationId, chat.messages)
      callbacks.onRunCheckpoint(conversationId, finishRun(conversationId, 'completed'))
    },
    onError: (err) => {
      callbacks.onModelStatus(conversationId, null)
      usagePartsRef.current.delete(conversationId)
      refs.current.updateMessages(conversationId, chat.messages)
      callbacks.onRunCheckpoint(conversationId, finishRun(conversationId, 'interrupted'))
      callbacks.onLocalError(conversationId, err.message || refs.current.t('chat.requestFailed'))
    },
  })
  const unsubMessages = chat['~registerMessagesCallback'](() => {
    refs.current.updateMessages(conversationId, chat.messages)
  }, 120)
  const unsubStatus = chat['~registerStatusCallback'](() => {
    callbacks.onStatus(conversationId, chat.status)
    if (!isChatStatusLoading(chat.status)) refs.current.updateMessages(conversationId, chat.messages)
  })
  return { chat, unsubscribe: () => { unsubMessages(); unsubStatus() } }
}

function handleChatDataPart(
  conversationId: string,
  part: { type: string; data: unknown },
  refs: RefObject<ChatSessionRefs>,
  usagePartsRef: RefObject<Map<string, LlmUsageMetrics[]>>,
  callbacks: ChatSessionCallbacks,
) {
  if (part.type === 'data-run-event') {
    callbacks.onRunCheckpoint(conversationId, appendRunEvent(conversationId, part.data as ChatRunEvent))
  }
  if (part.type === 'data-model-status') callbacks.onModelStatus(conversationId, part.data as ChatRunStatus)
  if (part.type === 'data-market-watch') refs.current.setMarketWatch(part.data as MarketWatchSnapshot)
  if (part.type === 'data-llm-usage') {
    const metrics = part.data as LlmUsageMetrics
    const prev = usagePartsRef.current.get(conversationId) ?? []
    const next = metrics.segmentIndex === 0 ? [metrics] : [...prev, metrics]
    usagePartsRef.current.set(conversationId, next)
    callbacks.onLlmUsage(conversationId, mergeLlmUsageMetrics(next))
  }
  if (part.type === 'data-stage-progress') {
    const progress = part.data as StageProgressStatus
    callbacks.onModelStatus(conversationId, progress.state === 'completed' ? null : progress)
  }
}

export function useAgentRunPolling(
  activeMessages: UIMessage[],
  conversations: ReadingRoomConversations,
  updateChatMessages: (conversationId: string, updater: (messages: UIMessage[]) => UIMessage[]) => void,
  token: string | undefined,
  setLocalError: (value: string) => void,
): AgentRunController {
  const [records, setRecords] = useState<Record<string, AgentRunRecord>>({})
  const tools = useMemo(
    () => collectConversationSandboxRunTools(activeMessages, conversations),
    [activeMessages, conversations],
  )
  const activeTools = useMemo(() => tools.filter((tool) => !isAgentRunTerminal(records[tool.runId] || tool.record)), [records, tools])

  useEffect(() => {
    if (tools.length === 0) return
    setRecords((current) => mergeAgentRunRecords(current, tools.map((tool) => tool.record)))
  }, [tools])

  const applyPushedRecord = useCallback((record: AgentRunRecord) => {
    setRecords((current) => mergeAgentRunRecords(current, [record]))
  }, [])
  const pushConnected = useAgentRunSocket(token, activeTools.length > 0, applyPushedRecord)

  useEffect(() => {
    if (!token || activeTools.length === 0) return
    let cancelled = false
    const poll = async () => {
      const results = await Promise.allSettled(activeTools.map(async (tool) => {
        const record = await fetchAgentRun(tool.runId, token)
        return { tool, record: record ?? expiredAgentRun(tool.record) }
      }))
      if (cancelled) return
      const next: AgentRunRecord[] = []
      for (const result of results) {
        if (result.status === 'fulfilled') next.push(result.value.record)
      }
      if (next.length > 0) setRecords((current) => mergeAgentRunRecords(current, next))
      const failure = results.find((result) => result.status === 'rejected')
      if (failure?.status === 'rejected') setLocalError(failure.reason instanceof Error ? failure.reason.message : '隔离任务状态读取失败')
    }
    void poll()
    // With a live push channel, polling is only a safety net against missed messages.
    const interval = window.setInterval(() => { void poll() }, pushConnected ? 15_000 : 2_000)
    return () => { cancelled = true; window.clearInterval(interval) }
  }, [activeTools, pushConnected, setLocalError, token])

  useEffect(() => {
    for (const tool of tools) {
      const record = records[tool.runId] || tool.record
      // Normalize the approval/output lifecycle as soon as the queued result exists, then
      // keep replacing that same output as polling advances it to a terminal state.
      conversations.replaceToolOutput(tool.conversationId, tool.toolCallId, record)
      updateChatMessages(tool.conversationId, (messages) => replaceConversationToolOutput(messages, tool.toolCallId, record))
    }
  }, [conversations, records, tools, updateChatMessages])

  const cancel = useCallback(async (runId: string) => {
    if (!token) return
    try {
      const record = await cancelAgentRun(runId, token)
      setRecords((current) => ({ ...current, [runId]: record }))
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '隔离任务取消失败')
    }
  }, [setLocalError, token])

  return useMemo(() => ({ records, cancel }), [cancel, records])
}

function collectConversationSandboxRunTools(
  messages: UIMessage[],
  conversations: ReadingRoomConversations,
): ConversationSandboxRunTool[] {
  const activeTools = collectSandboxRunTools(messages).map((tool) => ({ ...tool, conversationId: conversations.activeId }))
  const storedTools = conversations.items
    .filter((conversation) => conversation.id !== conversations.activeId)
    .flatMap((conversation) => collectSandboxRunTools(conversation.messages).map((tool) => ({ ...tool, conversationId: conversation.id })))
  return deduplicateConversationSandboxRunTools([...activeTools, ...storedTools])
}

function deduplicateConversationSandboxRunTools(tools: ConversationSandboxRunTool[]): ConversationSandboxRunTool[] {
  const runIds = new Set<string>()
  return tools.filter((tool) => {
    if (runIds.has(tool.runId)) return false
    runIds.add(tool.runId)
    return true
  })
}

export function useAgentRunInterpretation(
  conversationId: string,
  chat: ReadingRoomChat,
  sessions: ReadingRoomChatSessions,
  loading: boolean,
  t: (key: TranslationKey) => string,
): (runId: string) => void {
  return useCallback((runId: string) => {
    if (!conversationId) return
    const prompt = `请根据本轮已完成的隔离 Python 研究计算结果（runId: ${runId}）给出简明解读：说明结果、计算局限，以及它不构成投资建议。不要重新执行沙箱。`
    if (loading) {
      sessions.enqueueFor(conversationId, prompt)
      return
    }
    sessions.setLocalErrorFor(conversationId, '')
    chat.clearError()
    void chat.sendMessage({ text: prompt }).catch((error: unknown) => {
      sessions.setLocalErrorFor(conversationId, normalizeClientError(error, t))
    })
  }, [chat, conversationId, loading, sessions, t])
}

export function useChatConfig(
  token: string | undefined,
  t: (key: TranslationKey, vars?: Record<string, string>) => string,
): ChatConfig {
  const [config, setConfig] = useState<ChatConfig>({ configured: false, model: null })
  useEffect(() => {
    if (!token) return
    let cancelled = false
    fetchChatConfig(token, t)
      .then((next) => { if (!cancelled) setConfig(next) })
      .catch(() => {
        if (!cancelled) setConfig({ configured: false, model: null, error: t('chat.configUnreachable') })
      })
    return () => { cancelled = true }
  }, [t, token])
  return config
}

export function hasPendingToolApproval(messages: UIMessage[]): boolean {
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      if (!part || typeof part !== 'object') continue
      const state = 'state' in part ? String((part as { state?: unknown }).state ?? '') : ''
      if (state === 'approval-requested') return true
    }
  }
  return false
}

export function useAutoScroll(
  ref: RefObject<HTMLDivElement | null>,
  messages: UIMessage[],
  loading: boolean,
  queuedCount: number,
) {
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' })
  }, [messages, loading, queuedCount, ref])
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const next = { ...record }
  delete next[key]
  return next
}

function createQueuedMessageId(): string {
  return `queued-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function mergeAgentRunRecords(
  current: Record<string, AgentRunRecord>,
  next: AgentRunRecord[],
): Record<string, AgentRunRecord> {
  let changed = false
  const merged = { ...current }
  for (const record of next) {
    if (shouldReplaceAgentRunRecord(merged[record.id], record)) {
      merged[record.id] = record
      changed = true
    }
  }
  return changed ? merged : current
}

function shouldReplaceAgentRunRecord(current: AgentRunRecord | undefined, next: AgentRunRecord): boolean {
  if (!current) return true
  const currentRank = agentRunStatusRank(current)
  const nextRank = agentRunStatusRank(next)
  if (currentRank !== nextRank) return nextRank > currentRank
  if (current.status !== next.status) return false
  return JSON.stringify(current) !== JSON.stringify(next)
}

function agentRunStatusRank(record: AgentRunRecord): number {
  if (isAgentRunTerminal(record)) return 2
  return record.status === 'running' ? 1 : 0
}

function normalizeClientError(error: unknown, t: (key: TranslationKey) => string): string {
  return error instanceof Error ? error.message : t('chat.requestFailed')
}

function buildChatTransport(refs: RefObject<ChatSessionRefs>) {
  return new DefaultChatTransport({
    api: apiUrl('/api/chat'),
    headers: (): Record<string, string> => refs.current.token ? { Authorization: `Bearer ${refs.current.token}` } : {},
    body: () => ({ watchlist: refs.current.watchlist, marketWatch: refs.current.marketWatch }),
  })
}

async function fetchChatConfig(
  token: string,
  t: (key: TranslationKey, vars?: Record<string, string>) => string,
): Promise<ChatConfig> {
  let response: Response
  try {
    response = await fetch(apiUrl('/api/chat/config'), {
      headers: { Authorization: `Bearer ${token}` },
    })
  } catch {
    return { configured: false, model: null, error: t('chat.configUnreachable') }
  }
  if (!response.ok) return { configured: false, model: null, error: t('chat.configHttpError', { status: String(response.status) }) }
  return await response.json() as ChatConfig
}
