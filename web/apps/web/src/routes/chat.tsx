import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useChat } from '@ai-sdk/react'
import { useAuthStore } from '@/stores/auth'
import { usePreferences } from '@/lib/preferences'
import {
  CONVERSATION_SIDEBAR_STORAGE_KEY,
  isChatStatusLoading,
  useAgentRunInterpretation,
  useAgentRunPolling,
  useAutoScroll,
  useChatConfig,
  useReadingRoomActions,
  useReadingRoomChats,
  useSubmitHandler,
} from '@/features/reading-room/chat-state'
import { useReadingRoomConversations } from '@/features/reading-room/conversations'
import { ChatHeader } from '@/features/reading-room/header'
import { buildRunRecords } from '@/features/reading-room/run-records'
import { ChatMessages, ErrorBanner } from '@/features/reading-room/transcript'
import type { MarketWatchSnapshot, ReadingRoomTab, WatchItem } from '@/features/reading-room/types'
import { readBooleanStorage } from '@/features/reading-room/utils'
import { readMarketWatchCache, writeMarketWatchCache } from '@/features/reading-room/market-watch-cache'
import { useReadingRoomWatchlist } from '@/features/reading-room/watchlist-state'

const ACTIVE_TAB_SESSION_KEY = 'wyckoff:reading-room-active-tab-v1'

function useMarketWatch(userId: string | undefined, items: WatchItem[]) {
  const [marketWatch, setMarketWatch] = useState<MarketWatchSnapshot | null>(null)
  const codes = useMemo(() => items.map((item) => item.code), [items])
  const requestItems = useMemo(() => items.map(({ code, name }) => ({ code, name })), [items])
  const updateMarketWatch = useCallback((snapshot: MarketWatchSnapshot) => {
    setMarketWatch(snapshot)
    writeMarketWatchCache(userId, snapshot)
  }, [userId])
  useEffect(() => setMarketWatch(readMarketWatchCache(userId, codes)), [userId, codes])
  return { marketWatch, requestItems, updateMarketWatch }
}

function useInitialPrompt(configured: boolean, token: string | undefined, start: (rawText?: string) => void) {
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const prompt = (location.state as { initialPrompt?: unknown } | null)?.initialPrompt
    if (typeof prompt !== 'string' || !prompt.trim() || !token || !configured) return
    start(prompt)
    navigate(location.pathname, { replace: true, state: null })
  }, [configured, location.pathname, location.state, navigate, start, token])
}

export function ChatPage() {
  const session = useAuthStore((s) => s.session)
  const user = useAuthStore((s) => s.user)
  const { t } = usePreferences()
  const [input, setInput] = useState('')
  const [activeTab, setActiveTab] = useState<ReadingRoomTab>(readActiveTab)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readBooleanStorage(CONVERSATION_SIDEBAR_STORAGE_KEY, true))
  const scrollRef = useRef<HTMLDivElement>(null)
  const token = session?.access_token
  const config = useChatConfig(token, t)
  const watchlist = useReadingRoomWatchlist(user?.id)
  const { marketWatch, requestItems, updateMarketWatch } = useMarketWatch(user?.id, watchlist.items)
  const conversations = useReadingRoomConversations(user?.id)
  const sessions = useReadingRoomChats({
    conversations, token, configured: config.configured, t, watchlist: requestItems, marketWatch, setMarketWatch: updateMarketWatch,
  })
  const chat = useChat({ chat: sessions.activeChat, experimental_throttle: 120 })
  const loading = isChatStatusLoading(chat.status)
  const anyStreaming = sessions.runningIds.size > 0
  const activeId = conversations.activeId
  const changeActiveTab = useCallback((tab: ReadingRoomTab) => { setActiveTab(tab); writeActiveTab(tab) }, [])
  const setActiveLocalError = useCallback((message: string) => sessions.setLocalErrorFor(activeId, message), [activeId, sessions])
  const agentRuns = useAgentRunPolling(chat.messages, conversations, sessions.updateChatMessages, token, setActiveLocalError)
  const runRecords = useMemo(() => buildRunRecords(chat.messages, t), [chat.messages, t])
  useAutoScroll(scrollRef, activeTab === 'chat' ? chat.messages : [], activeTab === 'chat' && loading, activeTab === 'chat' ? sessions.activeQueue.length : 0)

  const handleSubmit = useSubmitHandler({
    conversationId: activeId, chat, config, input, loading, sessions, token, t, setActiveTab: changeActiveTab, setInput,
  })
  const actions = useReadingRoomActions({
    config, conversations, sessions, scrollRef, token, t, setActiveTab: changeActiveTab, setInput, setSidebarCollapsed,
  })
  useInitialPrompt(config.configured, token, actions.startNewConversation)
  const handleResumeRun = useCallback(() => {
    if (!activeId || loading) return
    changeActiveTab('chat')
    sessions.setLocalErrorFor(activeId, '')
    chat.clearError()
    void chat.sendMessage({
      text: '请继续完成上一轮分析。复用当前对话中已经完成的工具结果，不要重复已完成的数据读取；如果上一轮缺少关键数据，只补充缺失步骤，然后给出最终结论。',
    })
  }, [activeId, changeActiveTab, chat, loading, sessions])
  const handleInterpretAgentRun = useAgentRunInterpretation(activeId, chat, sessions, loading, t)

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden" data-reading-room-streaming={anyStreaming ? 'true' : 'false'}>
      <ChatHeader
        config={config}
        hasUser={Boolean(user)}
        activeTab={activeTab}
        messageCount={chat.messages.length}
        runningCount={sessions.runningIds.size}
        watchCount={watchlist.items.length}
        onTabChange={changeActiveTab}
      />
      <ChatMessages
        chat={chat}
        activeTab={activeTab}
        loading={loading}
        queuedMessages={sessions.activeQueue}
        conversations={conversations.items}
        activeConversationId={activeId}
        runningIds={sessions.runningIds}
        runRecords={runRecords}
        scrollRef={scrollRef}
        watchlist={watchlist.items}
        marketWatch={marketWatch}
        onOpenRecord={actions.openRunRecord}
        onNewConversation={actions.startNewConversation}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={actions.toggleSidebar}
        onSelectConversation={actions.selectConversation}
        onRemoveConversation={actions.removeConversation}
        onRenameConversation={actions.renameConversation}
        onPinStock={watchlist.add}
        onRemoveWatchItem={watchlist.remove}
        onStart={actions.startNewConversation}
        input={input}
        queuedCount={sessions.activeQueue.length}
        onClearQueue={() => sessions.clearQueueFor(activeId)}
        onInput={setInput}
        onSubmit={handleSubmit}
        onStop={() => sessions.stopConversation(activeId)}
        modelStatus={sessions.activeModelStatus}
        llmUsage={sessions.activeLlmUsage}
        runCheckpoint={sessions.activeRunCheckpoint}
        onResumeRun={handleResumeRun}
        onClearRunCheckpoint={() => sessions.clearRunCheckpointFor(activeId)}
        agentRunRecords={agentRuns.records}
        onCancelAgentRun={agentRuns.cancel}
        onInterpretAgentRun={handleInterpretAgentRun}
      />
      <ErrorBanner message={sessions.activeLocalError || chat.error?.message || ''} />
    </div>
  )
}

function readActiveTab(): ReadingRoomTab {
  if (typeof window === 'undefined') return 'desk'
  try {
    const value = window.sessionStorage.getItem(ACTIVE_TAB_SESSION_KEY)
    return value === 'chat' || value === 'watchlist' || value === 'desk' ? value : 'desk'
  } catch {
    return 'desk'
  }
}

function writeActiveTab(value: ReadingRoomTab): void {
  try {
    window.sessionStorage.setItem(ACTIVE_TAB_SESSION_KEY, value)
  } catch {
    // Session storage may be unavailable; the in-memory tab state still works.
  }
}
