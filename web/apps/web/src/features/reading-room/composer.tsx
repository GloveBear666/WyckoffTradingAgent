import { LoaderCircle, Send, Square, X } from 'lucide-react'
import { SLOW_TOOL_THRESHOLD_MS, formatElapsedMs } from '@wyckoff/shared'
import { AIDisclaimer } from '@/components/ai-disclaimer'
import { usePreferences } from '@/lib/preferences'
import type { ChatRunStatus } from './types'

export function ChatComposer(props: {
  input: string
  loading: boolean
  queuedCount: number
  onClearQueue: () => void
  onInput: (value: string) => void
  onSubmit: (e: React.FormEvent) => void
  onStop: () => void
}) {
  return (
    <div className="shrink-0 bg-background/30 backdrop-blur-md px-4 pb-5 pt-2 sm:px-6 border-t border-border/20">
      <div className="mx-auto w-full max-w-5xl">
        <QueueNotice count={props.queuedCount} onClear={props.onClearQueue} />
        <form onSubmit={props.onSubmit} className="flex items-center gap-2 rounded-2xl border border-border/85 bg-card/85 px-3.5 py-2 shadow-md hover:shadow-lg focus-within:ring-2 focus-within:ring-primary/20 focus-within:border-primary transition-all duration-200">
          <ComposerInput value={props.input} onInput={props.onInput} />
          <ComposerActions input={props.input} loading={props.loading} onStop={props.onStop} />
        </form>
        <div className="mt-2 text-center"><AIDisclaimer /></div>
      </div>
    </div>
  )
}

function QueueNotice({ count, onClear }: { count: number; onClear: () => void }) {
  const { t } = usePreferences()
  if (count === 0) return null
  return (
    <div className="mb-2 flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/45 px-3.5 py-1.5 text-xs text-muted-foreground">
      <span>{t('chat.queueCount').replace('{count}', String(count))}</span>
      <button type="button" onClick={onClear} className="inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 hover:bg-background hover:text-foreground cursor-pointer transition-colors duration-150">
        <X size={12} />
        {t('chat.clearQueue')}
      </button>
    </div>
  )
}

function ComposerInput({ value, onInput }: { value: string; onInput: (value: string) => void }) {
  const { t } = usePreferences()
  return (
    <input
      type="text"
      value={value}
      onChange={(e) => onInput(e.target.value)}
      placeholder={t('chat.placeholder')}
      aria-label={t('chat.placeholder')}
      className="flex-1 bg-transparent px-1.5 py-2 text-sm outline-none text-foreground placeholder:text-muted-foreground/60 font-semibold"
    />
  )
}

function ComposerActions({ input, loading, onStop }: { input: string; loading: boolean; onStop: () => void }) {
  const { t } = usePreferences()
  if (!loading) return <SendButton disabled={!input.trim()} label={t('chat.placeholder')} />
  return (
    <div className="flex items-center gap-1.5">
      <SendButton disabled={!input.trim()} label={t('chat.queueMessage')} />
      <button
        type="button"
        onClick={onStop}
        aria-label={t('chat.stop')}
        className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-600 text-white shadow-md shadow-rose-600/25 hover:bg-rose-700 hover:translate-y-[-1px] transition-all duration-200 cursor-pointer"
      >
        <Square size={14} fill="currentColor" />
      </button>
    </div>
  )
}

function SendButton({ disabled, label }: { disabled: boolean; label: string }) {
  return (
    <button
      type="submit"
      disabled={disabled}
      aria-label={label}
      className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-indigo-600 text-white shadow-md shadow-primary/25 hover:shadow-lg hover:translate-y-[-1px] disabled:translate-y-0 disabled:opacity-40 disabled:shadow-none transition-all duration-200 cursor-pointer"
    >
      <Send size={15} />
    </button>
  )
}

export function ThinkingBubble({ status, elapsedMs }: { status: ChatRunStatus | null; elapsedMs: number }) {
  const isStage = status?.kind === 'stage'
  const label = isStage ? (status.message || '正在分析') : '正在等待模型响应'
  const source = isStage ? status.source : undefined
  const isSlow = elapsedMs >= SLOW_TOOL_THRESHOLD_MS
  return (
    <div className="flex justify-start" role="status" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-background px-3 py-2 text-xs text-muted-foreground shadow-sm">
        <LoaderCircle size={13} className="shrink-0 animate-spin text-primary" />
        <span className="font-medium text-foreground">{label}</span>
        {source && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{source}</span>}
        {elapsedMs > 0 && <span className="tabular-nums text-[11px]">已用 {formatElapsedMs(elapsedMs)}</span>}
        {isSlow && <span className="text-[11px] text-amber-700 dark:text-amber-200">等待上游响应较久</span>}
      </div>
    </div>
  )
}
