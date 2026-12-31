import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { User, ShieldCheck, Database, Brain, Bell, ChevronDown, Eye, EyeOff, PlugZap, RefreshCw } from 'lucide-react'
import { apiFetch, apiUrl, getSelfHostAuthToken } from '@/lib/api-url'
import { isSelfHostWeb, supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { PROVIDERS, PROVIDER_LABELS, PROVIDER_BASE_URLS, PROVIDER_DEFAULT_MODELS, PROVIDER_PRESET_MODELS, REASONING_EFFORTS, TOOL_REASONING_EFFORTS } from '@wyckoff/shared'
import type { Provider, ReasoningEffort, ToolReasoningEffort } from '@wyckoff/shared'
import { usePreferences } from '@/lib/preferences'
import { buildSettingsCapabilityRows, summarizeSettingsCapabilities } from '@/lib/settings-capabilities'

interface ProviderConfig {
  api_key: string
  model: string
  base_url: string
}

type SettingsTab = 'capability' | 'sources' | 'model' | 'notifications' | 'account'
type SettingsRow = Record<string, unknown>
type CustomProviderInfo = Record<string, string>
type TestTarget = 'model' | 'dataSource'
type ConnectivityResult = { ok: boolean; message: string }
type ConnectivityState = Record<TestTarget, ConnectivityResult | null>
type ConnectivityRunning = Record<TestTarget, boolean>
type ToastKind = 'success' | 'error'

const SETTINGS_TABS = [
  { id: 'capability', labelKey: 'settings.capabilityCenter', Icon: ShieldCheck },
  { id: 'sources', labelKey: 'settings.dataSources', Icon: Database },
  { id: 'model', labelKey: 'settings.modelConfig', Icon: Brain },
  { id: 'notifications', labelKey: 'settings.notifications', Icon: Bell },
  { id: 'account', labelKey: 'settings.account', Icon: User },
] as const

export function SettingsPage() {
  const user = useAuthStore((s) => s.user)
  const { t } = usePreferences()
  const [activeTab, setActiveTab] = useState<SettingsTab>('capability')
  const { toast, toastKind, showToast, clearToast } = useSettingsToast()
  const form = useSettingsForm(user?.id, showToast, clearToast)
  const connectivity = useConnectivityTests({
    showToast,
    chatProvider: form.chatProvider,
    activeModelConfig: form.activeModelConfig,
    tradingviewSessionId: form.tradingviewSessionId,
    tradingviewSessionSign: form.tradingviewSessionSign,
  })
  const canSaveActiveTab =
    activeTab === 'sources'
    || activeTab === 'model'
    || activeTab === 'notifications'
    || (activeTab === 'capability' && form.hasUnsavedDraft)

  return (
    <div className="h-full overflow-auto p-4 sm:p-6 bg-background/50">
      <div className="mx-auto max-w-5xl">
        <h1 className="mb-6 bg-gradient-to-r from-primary to-indigo-500 bg-clip-text text-2xl font-bold tracking-tight text-transparent">
          {t('settings.title')}
        </h1>
        <SettingsToast toast={toast} kind={toastKind} />
        <div className="flex flex-col md:flex-row gap-6 items-start">
          <SettingsTabs activeTab={activeTab} onChange={setActiveTab} />
          <div className="flex-1 min-w-0 w-full animate-fade-in-up">
            {activeTab === 'account' && user && <AccountPanel email={user.email || ''} id={user.id} />}
            {activeTab === 'capability' && (
              <CapabilityPanel
                rows={form.settingsCapabilities}
                summary={form.settingsCapabilitySummary}
                testing={connectivity.testing}
                testResults={connectivity.testResults}
                canTestModel={Boolean(form.activeModelConfig?.api_key && form.activeModelConfig?.model)}
                canTestDataSource={true}
                onTestModel={connectivity.handleModelTest}
                onTestDataSource={connectivity.handleDataSourceTest}
              />
            )}
            {activeTab === 'sources' && (
              <SourcesPanel
                tradingviewSessionId={form.tradingviewSessionId}
                setTradingviewSessionId={form.setTradingviewSessionId}
                tradingviewSessionSign={form.tradingviewSessionSign}
                setTradingviewSessionSign={form.setTradingviewSessionSign}
              />
            )}
            {activeTab === 'model' && (
              <ModelPanel
                chatProvider={form.chatProvider}
                reasoningEffort={form.reasoningEffort}
                toolReasoningEffort={form.toolReasoningEffort}
                configs={form.configs}
                setChatProvider={form.setChatProvider}
                setReasoningEffort={form.setReasoningEffort}
                setToolReasoningEffort={form.setToolReasoningEffort}
                updateConfig={form.updateConfig}
              />
            )}
            {activeTab === 'notifications' && (
              <NotificationsPanel
                feishuWebhook={form.feishuWebhook}
                setFeishuWebhook={form.setFeishuWebhook}
                wecomWebhook={form.wecomWebhook}
                setWecomWebhook={form.setWecomWebhook}
                dingtalkWebhook={form.dingtalkWebhook}
                setDingtalkWebhook={form.setDingtalkWebhook}
                tgBotToken={form.tgBotToken}
                setTgBotToken={form.setTgBotToken}
                tgChatId={form.tgChatId}
                setTgChatId={form.setTgChatId}
              />
            )}
            {canSaveActiveTab && <SaveBar saving={form.saving} onSave={form.handleSave} />}
          </div>
        </div>
      </div>
    </div>
  )
}

function useSettingsToast() {
  const [toast, setToast] = useState('')
  const [toastKind, setToastKind] = useState<ToastKind>('success')
  const toastTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => clearTimeout(toastTimerRef.current), [])

  const clearToast = useCallback(() => {
    clearTimeout(toastTimerRef.current)
    setToast('')
  }, [])

  const showToast = useCallback((message: string, kind: ToastKind = 'success') => {
    setToastKind(kind)
    setToast(message)
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(''), 3000)
  }, [])

  return { toast, toastKind, showToast, clearToast }
}

function useSettingsForm(
  userId: string | undefined,
  showToast: (message: string, kind?: ToastKind) => void,
  clearToast: () => void,
) {
  const { t } = usePreferences()
  const draft = useSettingsDraftState()
  const [saving, setSaving] = useState(false)
  const [savedSnapshot, setSavedSnapshot] = useState<SettingsDraftSnapshot>(() => emptySettingsSnapshot())
  const capability = useSettingsCapabilityView(draft.fields, savedSnapshot)

  const loadSettings = useCallback(async (uid: string) => {
    let data: SettingsRow | null = null
    if (isSelfHostWeb) {
      const resp = await apiFetch('/api/settings').catch(() => null)
      if (resp?.ok) data = (await resp.json().catch(() => null)) as SettingsRow | null
    } else {
      const res = await supabase.from('user_settings').select('*').eq('user_id', uid).single()
      data = (res.data as SettingsRow | null) ?? null
    }
    if (!data) return
    const next = snapshotFromSettingsRow(data)
    draft.applySnapshot(next)
    setSavedSnapshot(next)
  }, [draft.applySnapshot])

  useEffect(() => {
    if (userId) void loadSettings(userId)
  }, [userId, loadSettings])

  const handleSave = useCallback(async () => {
    if (!userId) return
    setSaving(true)
    clearToast()
    const snapshot = draft.toSnapshot()
    const payload = buildSettingsPayload({
      userId,
      chatProvider: snapshot.chatProvider,
      reasoningEffort: snapshot.reasoningEffort,
      toolReasoningEffort: snapshot.toolReasoningEffort,
      configs: snapshot.configs,
      tradingviewSessionId: snapshot.tradingviewSessionId,
      tradingviewSessionSign: snapshot.tradingviewSessionSign,
      feishuWebhook: snapshot.feishuWebhook,
      wecomWebhook: snapshot.wecomWebhook,
      dingtalkWebhook: snapshot.dingtalkWebhook,
      tgBotToken: snapshot.tgBotToken,
      tgChatId: snapshot.tgChatId,
    })
    let saveError: string | null = null
    if (isSelfHostWeb) {
      const resp = await apiFetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch((err) => ({ ok: false, statusText: String(err) }) as Response)
      if (!resp.ok) saveError = resp.statusText || 'save failed'
    } else {
      const { error } = await supabase.from('user_settings').upsert(payload)
      if (error) saveError = error.message
    }
    setSaving(false)
    if (!saveError) setSavedSnapshot({ ...snapshot, configs: cloneProviderConfigs(snapshot.configs) })
    showToast(saveError ? t('settings.saveFailed', { message: saveError }) : t('settings.saved'), saveError ? 'error' : 'success')
  }, [clearToast, draft.toSnapshot, showToast, t, userId])

  return {
    ...draft.fields,
    saving,
    activeModelConfig: draft.fields.configs[draft.fields.chatProvider],
    ...capability,
    updateConfig: draft.updateConfig,
    handleSave,
  }
}

function useSettingsDraftState() {
  const [chatProvider, setChatProvider] = useState<Provider>('gemini')
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>('high')
  const [toolReasoningEffort, setToolReasoningEffort] = useState<ToolReasoningEffort>('medium')
  const [configs, setConfigs] = useState<Record<string, ProviderConfig>>(() => buildDefaultProviderConfigs())
  const [tradingviewSessionId, setTradingviewSessionId] = useState('')
  const [tradingviewSessionSign, setTradingviewSessionSign] = useState('')
  const [feishuWebhook, setFeishuWebhook] = useState('')
  const [wecomWebhook, setWecomWebhook] = useState('')
  const [dingtalkWebhook, setDingtalkWebhook] = useState('')
  const [tgBotToken, setTgBotToken] = useState('')
  const [tgChatId, setTgChatId] = useState('')

  const fields = {
    chatProvider, setChatProvider, reasoningEffort, setReasoningEffort, toolReasoningEffort, setToolReasoningEffort, configs,
    tradingviewSessionId, setTradingviewSessionId,
    tradingviewSessionSign, setTradingviewSessionSign,
    feishuWebhook, setFeishuWebhook, wecomWebhook, setWecomWebhook,
    dingtalkWebhook, setDingtalkWebhook, tgBotToken, setTgBotToken, tgChatId, setTgChatId,
  }

  const toSnapshot = useCallback((): SettingsDraftSnapshot => ({
    chatProvider, reasoningEffort, toolReasoningEffort, configs, tradingviewSessionId, tradingviewSessionSign, feishuWebhook, wecomWebhook, dingtalkWebhook, tgBotToken, tgChatId,
  }), [chatProvider, reasoningEffort, toolReasoningEffort, configs, dingtalkWebhook, feishuWebhook, tgBotToken, tgChatId, tradingviewSessionId, tradingviewSessionSign, wecomWebhook])

  const applySnapshot = useCallback((next: SettingsDraftSnapshot) => {
    setChatProvider(next.chatProvider)
    setReasoningEffort(next.reasoningEffort)
    setToolReasoningEffort(next.toolReasoningEffort)
    setConfigs(cloneProviderConfigs(next.configs))
    setTradingviewSessionId(next.tradingviewSessionId)
    setTradingviewSessionSign(next.tradingviewSessionSign)
    setFeishuWebhook(next.feishuWebhook)
    setWecomWebhook(next.wecomWebhook)
    setDingtalkWebhook(next.dingtalkWebhook)
    setTgBotToken(next.tgBotToken)
    setTgChatId(next.tgChatId)
  }, [])

  const updateConfig = useCallback((provider: string, field: keyof ProviderConfig, value: string) => {
    setConfigs((prev) => {
      const current = prev[provider] || { api_key: '', model: '', base_url: '' }
      return { ...prev, [provider]: { ...current, [field]: value } }
    })
  }, [])

  return { fields, toSnapshot, applySnapshot, updateConfig }
}

function useSettingsCapabilityView(
  fields: ReturnType<typeof useSettingsDraftState>['fields'],
  savedSnapshot: SettingsDraftSnapshot,
) {
  const { chatProvider, reasoningEffort, toolReasoningEffort, configs, tradingviewSessionId, tradingviewSessionSign, feishuWebhook, wecomWebhook, dingtalkWebhook, tgBotToken, tgChatId } = fields
  const activeModelConfig = configs[chatProvider]
  const savedModelConfig = savedSnapshot.configs[savedSnapshot.chatProvider]
  const settingsCapabilities = useMemo(
    () => buildSettingsCapabilityRows({
      tradingview: tradingviewSessionId || 'tradingview-public',
      savedTradingview: savedSnapshot.tradingviewSessionId || 'tradingview-public',
      modelProviderLabel: PROVIDER_LABELS[chatProvider],
      modelConfig: activeModelConfig,
      savedModelConfig,
      providerMatchesSaved: chatProvider === savedSnapshot.chatProvider,
    }),
    [tradingviewSessionId, chatProvider, activeModelConfig, savedSnapshot, savedModelConfig],
  )
  const settingsCapabilitySummary = useMemo(
    () => summarizeSettingsCapabilities(settingsCapabilities),
    [settingsCapabilities],
  )
  const hasUnsavedDraft = useMemo(
    () => !sameSettingsSnapshot(savedSnapshot, {
      chatProvider, reasoningEffort, toolReasoningEffort, configs, tradingviewSessionId, tradingviewSessionSign, feishuWebhook, wecomWebhook, dingtalkWebhook, tgBotToken, tgChatId,
    }),
    [savedSnapshot, chatProvider, reasoningEffort, toolReasoningEffort, configs, tradingviewSessionId, tradingviewSessionSign, feishuWebhook, wecomWebhook, dingtalkWebhook, tgBotToken, tgChatId],
  )
  return { settingsCapabilities, settingsCapabilitySummary, hasUnsavedDraft }
}

function snapshotFromSettingsRow(data: SettingsRow): SettingsDraftSnapshot {
  const provider = resolveProvider(data.chat_provider)
  const rawEffort = settingString(data.reasoning_effort).toLowerCase()
  const reasoningEffort: ReasoningEffort = (REASONING_EFFORTS as readonly string[]).includes(rawEffort)
    ? (rawEffort as ReasoningEffort)
    : 'high'
  const rawToolEffort = settingString(data.tool_reasoning_effort).toLowerCase()
  const toolReasoningEffort: ToolReasoningEffort = (TOOL_REASONING_EFFORTS as readonly string[]).includes(rawToolEffort)
    ? (rawToolEffort as ToolReasoningEffort)
    : 'medium'
  const configs = buildProviderConfigsFromSettings(data)
  return {
    chatProvider: provider,
    reasoningEffort,
    toolReasoningEffort,
    configs: cloneProviderConfigs(configs),
    tradingviewSessionId: settingString(data.tradingview_session_id),
    tradingviewSessionSign: settingString(data.tradingview_session_id_sign),
    feishuWebhook: String(data.feishu_webhook || ''),
    wecomWebhook: String(data.wecom_webhook || ''),
    dingtalkWebhook: String(data.dingtalk_webhook || ''),
    tgBotToken: String(data.tg_bot_token || ''),
    tgChatId: String(data.tg_chat_id || ''),
  }
}

function useConnectivityTests(args: {
  showToast: (message: string, kind?: ToastKind) => void
  chatProvider: Provider
  activeModelConfig?: ProviderConfig
  tradingviewSessionId: string
  tradingviewSessionSign: string
}) {
  const { t } = usePreferences()
  const { showToast, chatProvider, activeModelConfig, tradingviewSessionId, tradingviewSessionSign } = args
  const [testing, setTesting] = useState<ConnectivityRunning>({ model: false, dataSource: false })
  const [testResults, setTestResults] = useState<ConnectivityState>({ model: null, dataSource: null })

  const runConnectivityTest = useCallback(async (target: TestTarget, path: `/api/${string}`, payload: object) => {
    setTesting((prev) => ({ ...prev, [target]: true }))
    setTestResults((prev) => ({ ...prev, [target]: null }))
    try {
      const token = await currentAccessToken()
      if (!isSelfHostWeb && !token) throw new Error(t('settings.testLoginRequired'))
      const response = await fetch(apiUrl(path), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      })
      const data = await response.json().catch(() => ({})) as { ok?: boolean; message?: string; error?: string }
      if (!response.ok || data.ok !== true) throw new Error(data.error || t('settings.testFailed'))
      const result = { ok: true, message: data.message || t('settings.testSuccess') }
      setTestResults((prev) => ({ ...prev, [target]: result }))
      showToast(result.message)
    } catch (error) {
      const result = { ok: false, message: error instanceof Error ? error.message : t('settings.testFailed') }
      setTestResults((prev) => ({ ...prev, [target]: result }))
      showToast(result.message, 'error')
    } finally {
      setTesting((prev) => ({ ...prev, [target]: false }))
    }
  }, [showToast, t])

  const handleModelTest = useCallback(async () => {
    const config = activeModelConfig
    if (!config?.api_key || !config.model) {
      showToast(t('settings.testModelMissing'), 'error')
      return
    }
    await runConnectivityTest('model', '/api/settings/test-model', {
      provider: chatProvider,
      api_key: config.api_key,
      model: config.model,
      base_url: config.base_url,
    })
  }, [activeModelConfig, chatProvider, runConnectivityTest, showToast, t])

  const handleDataSourceTest = useCallback(async () => {
    await runConnectivityTest('dataSource', '/api/settings/test-data-source', {
      tradingview_session_id: tradingviewSessionId,
      tradingview_session_id_sign: tradingviewSessionSign,
    })
  }, [runConnectivityTest, tradingviewSessionId, tradingviewSessionSign])

  return { testing, testResults, handleModelTest, handleDataSourceTest }
}

function SettingsToast({ toast, kind }: { toast: string; kind: 'success' | 'error' }) {
  if (!toast) return null
  const toneClass = kind === 'error'
    ? 'bg-red-50 text-red-700 border-red-200 dark:bg-red-500/10 dark:text-red-200 dark:border-red-500/20'
    : 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-200 dark:border-indigo-500/20'
  return <div className={`mb-6 rounded-xl px-4 py-3 text-sm shadow-sm transition-all border ${toneClass}`}>{toast}</div>
}

function SettingsTabs({ activeTab, onChange }: { activeTab: SettingsTab; onChange: (tab: SettingsTab) => void }) {
  const { t } = usePreferences()
  return (
    <div className="flex w-full shrink-0 flex-row gap-1 overflow-auto border-b border-border pb-3 md:w-56 md:flex-col md:border-b-0 md:border-r md:pb-0 md:pr-4" role="tablist" aria-label={t('settings.title')}>
      {SETTINGS_TABS.map(({ id, labelKey, Icon }) => {
        const active = activeTab === id
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(id)}
            className={`flex items-center gap-2.5 px-3.5 py-2.5 text-xs font-semibold rounded-xl transition-all whitespace-nowrap ${
              active ? 'bg-primary/10 text-primary shadow-sm' : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
            }`}
          >
            <Icon size={15} />
            {t(labelKey)}
          </button>
        )
      })}
    </div>
  )
}

function AccountPanel({ email, id }: { email: string; id: string }) {
  const { t } = usePreferences()
  return (
    <section className="glass-panel rounded-2xl p-5">
      <h2 className="mb-4 text-sm font-semibold text-foreground flex items-center gap-2 border-b border-border/60 pb-2">
        <User size={16} className="text-primary" />
        {t('settings.account')}
      </h2>
      <div className="space-y-4 text-sm">
        <div className="flex items-center justify-between border-b border-border/30 pb-2">
          <span className="text-muted-foreground">Email</span>
          <span className="font-medium">{email}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">User ID</span>
          <span className="font-mono text-xs select-all bg-muted px-2 py-1 rounded-md border border-border/40">{id}</span>
        </div>
      </div>
    </section>
  )
}

function CapabilityPanel({
  rows,
  summary,
  testing,
  testResults,
  canTestModel,
  canTestDataSource,
  onTestModel,
  onTestDataSource,
}: {
  rows: ReturnType<typeof buildSettingsCapabilityRows>
  summary: ReturnType<typeof summarizeSettingsCapabilities>
  testing: ConnectivityRunning
  testResults: ConnectivityState
  canTestModel: boolean
  canTestDataSource: boolean
  onTestModel: () => void
  onTestDataSource: () => void
}) {
  const { t } = usePreferences()
  return (
    <section className="space-y-4">
      <div className="rounded-2xl border border-border bg-card/65 p-5 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold">{t('settings.capabilityCenter')}</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {t('settings.capabilitySummary', { ready: summary.readyCount, total: summary.totalCount })}
            </p>
            {summary.hasUnsavedChanges && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t('settings.capabilityUnsavedHint')}</p>
            )}
          </div>
          <span
            className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${summaryPillClass(summary)}`}
          >
            {summary.readyCount}/{summary.totalCount}
          </span>
        </div>
        <div className="mt-4 h-2 w-full rounded-full bg-muted overflow-hidden">
          <div
            className={`h-full transition-all duration-500 rounded-full ${
              summary.hasUnsavedChanges
                ? 'bg-gradient-to-r from-amber-400 to-amber-500'
                : 'bg-gradient-to-r from-primary to-indigo-500'
            }`}
            style={{ width: `${((summary.readyCount + summary.unsavedCount) / summary.totalCount) * 100}%` }}
          />
        </div>
        <ConnectivityActions
          testing={testing}
          testResults={testResults}
          canTestModel={canTestModel}
          canTestDataSource={canTestDataSource}
          onTestModel={onTestModel}
          onTestDataSource={onTestDataSource}
        />
      </div>
      <div className="space-y-3">
        {rows.map((row) => <CapabilityRow key={row.id} row={row} />)}
      </div>
    </section>
  )
}

function ConnectivityActions(props: {
  testing: ConnectivityRunning
  testResults: ConnectivityState
  canTestModel: boolean
  canTestDataSource: boolean
  onTestModel: () => void
  onTestDataSource: () => void
}) {
  const { t } = usePreferences()
  return (
    <div className="mt-4 grid gap-3 lg:grid-cols-2">
      <ConnectivityButton
        label={t('settings.testModel')}
        hint={t('settings.testModelHint')}
        runningLabel={t('settings.testing')}
        running={props.testing.model}
        disabled={!props.canTestModel}
        result={props.testResults.model}
        onClick={props.onTestModel}
      />
      <ConnectivityButton
        label={t('settings.testDataSource')}
        hint={t('settings.testDataSourceHint')}
        runningLabel={t('settings.testing')}
        running={props.testing.dataSource}
        disabled={!props.canTestDataSource}
        result={props.testResults.dataSource}
        onClick={props.onTestDataSource}
      />
    </div>
  )
}

function ConnectivityButton({ label, hint, runningLabel, running, disabled, result, onClick }: {
  label: string
  hint: string
  runningLabel: string
  running: boolean
  disabled: boolean
  result: ConnectivityResult | null
  onClick: () => void
}) {
  const resultClass = result?.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-red-600 dark:text-red-300'
  return (
    <div className="rounded-xl border border-border bg-background/45 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onClick}
          disabled={running || disabled}
          className="inline-flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-semibold text-primary transition hover:bg-primary/15 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <PlugZap size={14} />
          {running ? runningLabel : label}
        </button>
        {result && <span className={`text-xs font-medium ${resultClass}`}>{result.message}</span>}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{hint}</p>
    </div>
  )
}

function CapabilityRow({ row }: { row: ReturnType<typeof buildSettingsCapabilityRows>[number] }) {
  const { t } = usePreferences()
  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-border bg-card/40 p-4 hover:bg-card/75 transition-all">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-semibold text-foreground">{row.name}</span>
          {row.badgeLabelKeys.map((key) => <Badge key={key}>{t(key)}</Badge>)}
          {row.badgeLabels?.map((label) => <Badge key={label}>{label}</Badge>)}
        </div>
        <div className="mt-1 text-xs text-muted-foreground font-medium">{row.capabilityLabelKeys.map((key) => t(key)).join(' · ')}</div>
        <div className="mt-1 text-[11px] text-muted-foreground/80 leading-relaxed">{t(row.noteKey)}</div>
      </div>
      <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${statusPillClass(row.status)}`}>
          <span className={`pulse-dot ${statusDotClass(row.status)}`} />
          <span>{t(row.statusLabelKey)}</span>
        </span>
      </div>
    </div>
  )
}

function SourcesPanel({
  tradingviewSessionId,
  setTradingviewSessionId,
  tradingviewSessionSign,
  setTradingviewSessionSign,
}: {
  tradingviewSessionId: string
  setTradingviewSessionId: (value: string) => void
  tradingviewSessionSign: string
  setTradingviewSessionSign: (value: string) => void
}) {
  return (
    <section className="space-y-4">
      <div className="glass-panel rounded-2xl p-5 space-y-4 shadow-sm">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">TradingView 数据源（美股 &amp; 加密货币）</h3>
          <p className="text-xs text-muted-foreground">
            填入 TradingView 订阅账号的 Cookie（sessionid 与可选 sessionid_sign）以解锁实时行情与高级数据权限；留空也可使用公开行情与日 K。
          </p>
        </div>
        <Input label="TradingView sessionid" type="password" value={tradingviewSessionId} onChange={setTradingviewSessionId} placeholder="留空使用公开权限，或填写订阅 sessionid" />
        <Input label="TradingView sessionid_sign (可选)" type="password" value={tradingviewSessionSign} onChange={setTradingviewSessionSign} placeholder="v3:..." />
      </div>
    </section>
  )
}

const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: '低（快速响应）',
  medium: '中（均衡思考）',
  high: '高（深度推理 · 推荐）',
  max: '极高（最大思考深度）',
}

function toolReasoningEffortLabel(effort: ToolReasoningEffort, mainEffort: ReasoningEffort): string {
  if (effort === 'inherit') return `跟随主思考深度（${REASONING_EFFORT_LABELS[mainEffort]}）`
  if (effort === 'medium') return '中（均衡思考 · 推荐）'
  if (effort === 'high') return '高（深度推理）'
  return REASONING_EFFORT_LABELS[effort]
}

function ModelPanel({ chatProvider, reasoningEffort, toolReasoningEffort, configs, setChatProvider, setReasoningEffort, setToolReasoningEffort, updateConfig }: {
  chatProvider: Provider
  reasoningEffort: ReasoningEffort
  toolReasoningEffort: ToolReasoningEffort
  configs: Record<string, ProviderConfig>
  setChatProvider: (provider: Provider) => void
  setReasoningEffort: (effort: ReasoningEffort) => void
  setToolReasoningEffort: (effort: ToolReasoningEffort) => void
  updateConfig: (provider: string, field: keyof ProviderConfig, value: string) => void
}) {
  const { t } = usePreferences()
  return (
    <section className="space-y-5">
      <div className="glass-panel rounded-2xl p-5 shadow-sm space-y-4">
        <div>
          <label className="mb-1.5 block text-xs font-semibold text-muted-foreground">{t('settings.provider')}</label>
          <select
            value={chatProvider}
            onChange={(e) => setChatProvider(e.target.value as Provider)}
            className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none transition focus:ring-2 focus:ring-primary/20 focus:border-primary font-medium"
          >
            {PROVIDERS.map((provider) => <option key={provider} value={provider}>{PROVIDER_LABELS[provider]}</option>)}
          </select>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-muted-foreground">主思考深度（Reasoning Effort）</label>
            <select
              value={reasoningEffort}
              onChange={(e) => setReasoningEffort(e.target.value as ReasoningEffort)}
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none transition focus:ring-2 focus:ring-primary/20 focus:border-primary font-medium"
            >
              {REASONING_EFFORTS.map((effort) => (
                <option key={effort} value={effort}>{REASONING_EFFORT_LABELS[effort]}</option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-muted-foreground">
              作用于读盘室主结论、持仓诊断与多标的对抗（Gemini 2.5/3.x/4、Meta Muse、DeepSeek、Claude、OpenAI 自动适配）。
            </p>
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-muted-foreground">子工具思考深度（Tool Reasoning）</label>
            <select
              value={toolReasoningEffort}
              onChange={(e) => setToolReasoningEffort(e.target.value as ToolReasoningEffort)}
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none transition focus:ring-2 focus:ring-primary/20 focus:border-primary font-medium"
            >
              {TOOL_REASONING_EFFORTS.map((effort) => (
                <option key={effort} value={effort}>{toolReasoningEffortLabel(effort, reasoningEffort)}</option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-muted-foreground">
              作用于读盘室内部调用的单股威科夫诊断、指数复盘、策略建议与研报；档位越高判断越细，耗时也越长。
            </p>
          </div>
        </div>
      </div>
      <div className="space-y-3">
        {PROVIDERS.map((provider) => (
          <ProviderDetails key={provider} provider={provider} config={configs[provider]} updateConfig={updateConfig} />
        ))}
      </div>
    </section>
  )
}

const CUSTOM_MODEL_VALUE = '__custom__'

function ProviderDetails({ provider, config, updateConfig }: {
  provider: Provider
  config?: ProviderConfig
  updateConfig: (provider: string, field: keyof ProviderConfig, value: string) => void
}) {
  const { t } = usePreferences()
  const apiKey = config?.api_key || ''
  const model = config?.model || ''
  const baseUrl = config?.base_url || ''
  return (
    <details className="group rounded-2xl border border-border bg-card/45 overflow-hidden [&_summary::-webkit-details-marker]:hidden" open={provider === 'gemini' || provider === 'muse'}>
      <summary className="flex items-center justify-between cursor-pointer p-4 text-xs font-bold select-none hover:bg-muted/30 transition-colors">
        <div className="flex items-center gap-2">
          <span>{PROVIDER_LABELS[provider]}</span>
          {apiKey && <span className="flex h-1.5 w-1.5 rounded-full bg-indigo-500 pulse-dot" />}
        </div>
        <span className="text-muted-foreground transition-transform duration-200 group-open:rotate-180">
          <ChevronDown size={14} />
        </span>
      </summary>
      <div className="space-y-4 border-t border-border/50 p-4 bg-muted/10">
        <Input label={t('settings.apiKey')} type="password" value={apiKey} onChange={(value) => updateConfig(provider, 'api_key', value)} placeholder="AIza... / meta-... / sk-..." />
        <ModelSelectorField
          provider={provider}
          apiKey={apiKey}
          baseUrl={baseUrl}
          value={model}
          onChange={(value) => updateConfig(provider, 'model', value)}
        />
        <Input label={t('settings.baseUrl')} value={baseUrl} onChange={(value) => updateConfig(provider, 'base_url', value)} placeholder={PROVIDER_BASE_URLS[provider]} />
      </div>
    </details>
  )
}

function useProviderModels(provider: Provider, trimmedKey: string, baseUrl: string) {
  const [models, setModels] = useState<string[]>(() => [...PROVIDER_PRESET_MODELS[provider]])
  const [loading, setLoading] = useState(false)
  const [statusNote, setStatusNote] = useState('')

  const loadModels = useCallback(async (signal?: AbortSignal) => {
    if (trimmedKey.length < 6) {
      setModels([...PROVIDER_PRESET_MODELS[provider]])
      setStatusNote('')
      return
    }
    setLoading(true)
    setStatusNote('')
    try {
      const token = await currentAccessToken()
      const resp = await fetch(apiUrl('/api/settings/models'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ provider, api_key: trimmedKey, base_url: baseUrl.trim() }),
        signal,
      })
      const data = (await resp.json().catch(() => null)) as { live?: boolean; models?: string[]; error?: string } | null
      if (signal?.aborted) return
      const next = Array.isArray(data?.models) && data.models.length > 0 ? data.models : [...PROVIDER_PRESET_MODELS[provider]]
      setModels(next)
      setStatusNote(data?.live ? `已从 API 获取 ${next.length} 个模型` : (data?.error ? `${data.error}，已展示预设列表` : '已加载预设模型'))
    } catch {
      if (signal?.aborted) return
      setModels([...PROVIDER_PRESET_MODELS[provider]])
      setStatusNote('拉取失败，已展示预设列表')
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [provider, trimmedKey, baseUrl])

  useEffect(() => {
    if (trimmedKey.length < 6) {
      setModels([...PROVIDER_PRESET_MODELS[provider]])
      setStatusNote('')
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => { void loadModels(controller.signal) }, 500)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [trimmedKey, provider, baseUrl, loadModels])

  return { models, loading, statusNote, loadModels }
}

function ModelSelectorField({ provider, apiKey, baseUrl, value, onChange }: {
  provider: Provider
  apiKey: string
  baseUrl: string
  value: string
  onChange: (v: string) => void
}) {
  const { t } = usePreferences()
  const [customMode, setCustomMode] = useState(false)
  const trimmedKey = apiKey.trim()
  const { models, loading, statusNote, loadModels } = useProviderModels(provider, trimmedKey, baseUrl)

  const options = useMemo(() => {
    const list = [...models]
    if (value && !list.includes(value)) list.unshift(value)
    return list
  }, [models, value])

  const selectValue = customMode ? CUSTOM_MODEL_VALUE : (value || options[0] || PROVIDER_DEFAULT_MODELS[provider])

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label className="block text-xs font-semibold text-muted-foreground">{t('settings.model')}</label>
        {trimmedKey.length >= 6 && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadModels()}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
            {loading ? '获取中...' : '刷新模型列表'}
          </button>
        )}
      </div>
      <select
        value={trimmedKey ? selectValue : ''}
        disabled={!trimmedKey}
        onChange={(e) => {
          const picked = e.target.value
          if (picked === CUSTOM_MODEL_VALUE) {
            setCustomMode(true)
            return
          }
          setCustomMode(false)
          onChange(picked)
        }}
        className="w-full rounded-xl border border-border bg-background/80 px-3.5 py-2.5 text-sm outline-none transition focus:ring-2 focus:ring-primary/20 focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {!trimmedKey ? (
          <option value="">请先输入上方 API Key，再选择模型类型</option>
        ) : (
          <>
            {options.map((item) => (
              <option key={item} value={item}>{item}</option>
            ))}
            <option value={CUSTOM_MODEL_VALUE}>自定义模型名称...</option>
          </>
        )}
      </select>
      {trimmedKey && customMode && (
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={PROVIDER_DEFAULT_MODELS[provider]}
          className="w-full rounded-xl border border-border bg-background/50 px-3.5 py-2 text-sm outline-none transition focus:ring-2 focus:ring-primary/20 focus:border-primary"
        />
      )}
      {statusNote && <p className="text-[11px] text-muted-foreground">{statusNote}</p>}
    </div>
  )
}

function NotificationsPanel(props: {
  feishuWebhook: string
  setFeishuWebhook: (value: string) => void
  wecomWebhook: string
  setWecomWebhook: (value: string) => void
  dingtalkWebhook: string
  setDingtalkWebhook: (value: string) => void
  tgBotToken: string
  setTgBotToken: (value: string) => void
  tgChatId: string
  setTgChatId: (value: string) => void
}) {
  const { t } = usePreferences()
  return (
    <section className="glass-panel rounded-2xl p-5 space-y-4 shadow-sm">
      <h2 className="mb-2 text-sm font-semibold text-foreground flex items-center gap-2 border-b border-border/60 pb-2">
        <Bell size={16} className="text-primary" />
        {t('settings.notifications')}
      </h2>
      <div className="space-y-4">
        <Input label={t('settings.feishuWebhook')} type="password" value={props.feishuWebhook} onChange={props.setFeishuWebhook} />
        <Input label={t('settings.wecomWebhook')} type="password" value={props.wecomWebhook} onChange={props.setWecomWebhook} />
        <Input label={t('settings.dingtalkWebhook')} type="password" value={props.dingtalkWebhook} onChange={props.setDingtalkWebhook} />
        <Input label="Telegram Bot Token" type="password" value={props.tgBotToken} onChange={props.setTgBotToken} />
        <Input label="Telegram Chat ID" value={props.tgChatId} onChange={props.setTgChatId} />
      </div>
    </section>
  )
}

function SaveBar({ saving, onSave }: { saving: boolean; onSave: () => void }) {
  const { t } = usePreferences()
  return (
    <div className="mt-6 border-t border-border/60 pt-4">
      <button
        type="button"
        onClick={onSave}
        disabled={saving}
        className="w-full rounded-xl bg-gradient-to-r from-primary to-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-md shadow-primary/10 hover:shadow-lg hover:shadow-primary/20 transition-all disabled:opacity-50 cursor-pointer"
      >
        {saving ? t('settings.saving') : t('settings.saveConfig')}
      </button>
    </div>
  )
}

function Badge({ children }: { children: React.ReactNode }) {
  return <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{children}</span>
}

function Input({ label, value, onChange, type = 'text', placeholder = '' }: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  placeholder?: string
}) {
  const [showPassword, setShowPassword] = useState(false)
  const isPassword = type === 'password'
  const inputType = isPassword ? (showPassword ? 'text' : 'password') : type

  return (
    <div>
      <label className="mb-1.5 block text-xs font-semibold text-muted-foreground">{label}</label>
      <div className="relative flex items-center">
        <input
          type={inputType}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-xl border border-border bg-background/50 pl-3.5 pr-10 py-2.5 text-sm outline-none transition focus:ring-2 focus:ring-primary/20 focus:border-primary"
        />
        {isPassword && value && (
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            className="absolute right-3 text-muted-foreground hover:text-foreground cursor-pointer"
          >
            {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        )}
      </div>
    </div>
  )
}

function buildDefaultProviderConfigs(): Record<string, ProviderConfig> {
  return Object.fromEntries(PROVIDERS.map((provider) => [provider, {
    api_key: '',
    model: PROVIDER_DEFAULT_MODELS[provider],
    base_url: PROVIDER_BASE_URLS[provider] || '',
  }]))
}

async function currentAccessToken(): Promise<string> {
  if (isSelfHostWeb) return getSelfHostAuthToken() || 'selfhost-local'
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token || ''
}

function buildProviderConfigsFromSettings(data: SettingsRow): Record<string, ProviderConfig> {
  const custom = parseCustomProviders(data.custom_providers)
  const cfgs = buildDefaultProviderConfigs()
  for (const provider of PROVIDERS) {
    if (provider === 'gemini' || provider === 'muse' || provider === 'openai' || provider === 'deepseek' || provider === 'anthropic') {
      cfgs[provider] = {
        api_key: settingString(data[`${provider}_api_key`]),
        model: settingString(data[`${provider}_model`]) || PROVIDER_DEFAULT_MODELS[provider],
        base_url: settingString(data[`${provider}_base_url`]) || PROVIDER_BASE_URLS[provider],
      }
      continue
    }
    const info = custom[provider] || {}
    cfgs[provider] = {
      api_key: info.apikey || info.api_key || '',
      model: info.model || PROVIDER_DEFAULT_MODELS[provider],
      base_url: info.baseurl || info.base_url || PROVIDER_BASE_URLS[provider] || '',
    }
  }
  return cfgs
}

function buildSettingsPayload(args: {
  userId: string
  chatProvider: Provider
  reasoningEffort: ReasoningEffort
  toolReasoningEffort: ToolReasoningEffort
  configs: Record<string, ProviderConfig>
  tradingviewSessionId: string
  tradingviewSessionSign: string
  feishuWebhook: string
  wecomWebhook: string
  dingtalkWebhook: string
  tgBotToken: string
  tgChatId: string
}) {
  return {
    user_id: args.userId,
    chat_provider: args.chatProvider,
    reasoning_effort: args.reasoningEffort,
    ...(isSelfHostWeb ? { tool_reasoning_effort: args.toolReasoningEffort } : {}),
    gemini_api_key: args.configs.gemini?.api_key || '',
    gemini_model: args.configs.gemini?.model || PROVIDER_DEFAULT_MODELS.gemini,
    gemini_base_url: args.configs.gemini?.base_url || PROVIDER_BASE_URLS.gemini,
    muse_api_key: args.configs.muse?.api_key || '',
    muse_model: args.configs.muse?.model || PROVIDER_DEFAULT_MODELS.muse,
    muse_base_url: args.configs.muse?.base_url || PROVIDER_BASE_URLS.muse,
    openai_api_key: args.configs.openai?.api_key || '',
    openai_model: args.configs.openai?.model || PROVIDER_DEFAULT_MODELS.openai,
    openai_base_url: args.configs.openai?.base_url || PROVIDER_BASE_URLS.openai,
    deepseek_api_key: args.configs.deepseek?.api_key || '',
    deepseek_model: args.configs.deepseek?.model || PROVIDER_DEFAULT_MODELS.deepseek,
    deepseek_base_url: args.configs.deepseek?.base_url || PROVIDER_BASE_URLS.deepseek,
    anthropic_api_key: args.configs.anthropic?.api_key || '',
    anthropic_model: args.configs.anthropic?.model || PROVIDER_DEFAULT_MODELS.anthropic,
    anthropic_base_url: args.configs.anthropic?.base_url || PROVIDER_BASE_URLS.anthropic,
    tradingview_session_id: args.tradingviewSessionId,
    tradingview_session_id_sign: args.tradingviewSessionSign,
    feishu_webhook: args.feishuWebhook,
    wecom_webhook: args.wecomWebhook,
    dingtalk_webhook: args.dingtalkWebhook,
    tg_bot_token: args.tgBotToken,
    tg_chat_id: args.tgChatId,
  }
}

function parseCustomProviders(raw: unknown): Record<string, CustomProviderInfo> {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {})
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, normalizeProviderInfo(value)]))
  } catch {
    return {}
  }
}

function normalizeProviderInfo(value: unknown): CustomProviderInfo {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, settingString(item)]))
}

function settingString(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value)
}

function resolveProvider(raw: unknown): Provider {
  return PROVIDERS.includes(raw as Provider) ? raw as Provider : 'gemini'
}

function summaryPillClass(summary: ReturnType<typeof summarizeSettingsCapabilities>): string {
  if (summary.isFullyConfigured) {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-300'
  }
  if (summary.hasUnsavedChanges) {
    return 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300'
  }
  return 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300'
}

function statusPillClass(status: ReturnType<typeof buildSettingsCapabilityRows>[number]['status']): string {
  if (status === 'ready') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-300'
  }
  if (status === 'unsaved') {
    return 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300'
  }
  return 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300'
}

function statusDotClass(status: ReturnType<typeof buildSettingsCapabilityRows>[number]['status']): string {
  if (status === 'ready') return 'text-emerald-500 bg-emerald-500'
  if (status === 'unsaved') return 'text-amber-500 bg-amber-500'
  return 'text-rose-500 bg-rose-500'
}

interface SettingsDraftSnapshot {
  chatProvider: Provider
  reasoningEffort: ReasoningEffort
  toolReasoningEffort: ToolReasoningEffort
  configs: Record<string, ProviderConfig>
  tradingviewSessionId: string
  tradingviewSessionSign: string
  feishuWebhook: string
  wecomWebhook: string
  dingtalkWebhook: string
  tgBotToken: string
  tgChatId: string
}

function emptySettingsSnapshot(): SettingsDraftSnapshot {
  return {
    chatProvider: 'gemini',
    reasoningEffort: 'high',
    toolReasoningEffort: 'medium',
    configs: buildDefaultProviderConfigs(),
    tradingviewSessionId: '',
    tradingviewSessionSign: '',
    feishuWebhook: '',
    wecomWebhook: '',
    dingtalkWebhook: '',
    tgBotToken: '',
    tgChatId: '',
  }
}

function cloneProviderConfigs(configs: Record<string, ProviderConfig>): Record<string, ProviderConfig> {
  return Object.fromEntries(
    Object.entries(configs).map(([provider, config]) => [provider, { ...config }]),
  )
}

function sameSettingsSnapshot(left: SettingsDraftSnapshot, right: SettingsDraftSnapshot): boolean {
  if (left.chatProvider !== right.chatProvider) return false
  if (left.reasoningEffort !== right.reasoningEffort) return false
  if (left.toolReasoningEffort !== right.toolReasoningEffort) return false
  if (left.tradingviewSessionId.trim() !== right.tradingviewSessionId.trim()) return false
  if (left.tradingviewSessionSign.trim() !== right.tradingviewSessionSign.trim()) return false
  if (left.feishuWebhook.trim() !== right.feishuWebhook.trim()) return false
  if (left.wecomWebhook.trim() !== right.wecomWebhook.trim()) return false
  if (left.dingtalkWebhook.trim() !== right.dingtalkWebhook.trim()) return false
  if (left.tgBotToken.trim() !== right.tgBotToken.trim()) return false
  if (left.tgChatId.trim() !== right.tgChatId.trim()) return false
  const providers = new Set([...Object.keys(left.configs), ...Object.keys(right.configs)])
  for (const provider of providers) {
    const a = left.configs[provider] || { api_key: '', model: '', base_url: '' }
    const b = right.configs[provider] || { api_key: '', model: '', base_url: '' }
    if (a.api_key.trim() !== b.api_key.trim() || a.model.trim() !== b.model.trim() || a.base_url.trim() !== b.base_url.trim()) {
      return false
    }
  }
  return true
}
