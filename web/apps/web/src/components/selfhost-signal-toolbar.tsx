import { useState, type FormEvent } from 'react'
import { Plus, RefreshCw, Webhook } from 'lucide-react'
import { apiFetch } from '@/lib/api-url'

export type SelfHostMarketFilter = 'all' | 'us' | 'crypto'

interface ToolbarProps {
  marketFilter: SelfHostMarketFilter
  onMarketFilterChange: (next: SelfHostMarketFilter) => void
  webhookConfigured: boolean
  counts: Record<string, number>
  onMutated: () => Promise<unknown>
}

export function SelfHostSignalToolbar({
  marketFilter,
  onMarketFilterChange,
  webhookConfigured,
  counts,
  onMutated,
}: ToolbarProps) {
  const [openAdd, setOpenAdd] = useState(false)
  const [busy, setBusy] = useState<'none' | 'reprice' | 'add'>('none')
  const [notice, setNotice] = useState<string | null>(null)

  const handleReprice = async () => {
    setBusy('reprice')
    setNotice(null)
    try {
      const resp = await apiFetch('/api/signals/reprice', { method: 'POST' })
      const data = await resp.json() as { ok?: boolean; updated_signals?: number; repriced_symbols?: number; failed?: unknown[]; error?: string }
      if (!resp.ok || !data.ok) throw new Error(data.error || '刷新收益失败')
      setNotice(`已用 TradingView 日K刷新 ${data.repriced_symbols ?? 0} 个标的 / ${data.updated_signals ?? 0} 条信号（失败 ${data.failed?.length ?? 0}）并重算归因。`)
      await onMutated()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '刷新收益失败')
    } finally {
      setBusy('none')
    }
  }

  return (
    <div className="mb-4 space-y-3 rounded-lg border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <MarketFilterTabs value={marketFilter} onChange={onMarketFilterChange} />
          <span className="text-xs text-muted-foreground">
            待确认 {counts.pending ?? 0} · 存活 {counts.survived ?? 0} · 已确认 {counts.confirmed ?? 0} · 失效 {counts.expired ?? 0}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setOpenAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-muted"
          >
            <Plus size={14} /> 录入信号
          </button>
          <button
            type="button"
            disabled={busy !== 'none'}
            onClick={() => void handleReprice()}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw size={14} className={busy === 'reprice' ? 'animate-spin' : ''} />
            刷新收益并重算归因
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Webhook size={13} />
        <span>
          TradingView Webhook: <code className="rounded bg-muted px-1 py-0.5">POST /api/signals/webhook/tradingview</code>
          {' '}({webhookConfigured ? '已配置密钥' : '未配置 TRADINGVIEW_WEBHOOK_SECRET，暂拒外部写入'})
        </span>
      </div>

      {openAdd && (
        <AddSignalForm
          busy={busy !== 'none'}
          onBusyChange={(next) => setBusy(next ? 'add' : 'none')}
          onDone={async (msg) => {
            setNotice(msg)
            setOpenAdd(false)
            await onMutated()
          }}
          onError={(msg) => setNotice(msg)}
        />
      )}
      {notice && <p className="text-xs text-foreground">{notice}</p>}
    </div>
  )
}

function AddSignalForm({
  busy,
  onBusyChange,
  onDone,
  onError,
}: {
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onDone: (msg: string) => Promise<void>
  onError: (msg: string) => void
}) {
  const [code, setCode] = useState('')
  const [signalType, setSignalType] = useState('spring')
  const [price, setPrice] = useState('')
  const [reason, setReason] = useState('')

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!code.trim()) return
    onBusyChange(true)
    try {
      const resp = await apiFetch('/api/signals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: code.trim(),
          signal_type: signalType.trim() || 'manual',
          initial_price: price.trim() ? Number(price) : null,
          reason: reason.trim() || null,
        }),
      })
      const data = await resp.json() as { ok?: boolean; created?: boolean; dedupe_reason?: string; error?: string }
      if (!resp.ok || !data.ok) throw new Error(data.error || '录入失败')
      const msg = data.created ? `已录入 ${code.trim().toUpperCase()} (${signalType})。` : `跳过重复信号（${data.dedupe_reason || '已存在'}）。`
      setCode('')
      setPrice('')
      setReason('')
      await onDone(msg)
    } catch (err) {
      onError(err instanceof Error ? err.message : '录入失败')
    } finally {
      onBusyChange(false)
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-2 border-t border-border pt-3 sm:grid-cols-5">
      <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="AAPL / BTCUSDT" className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" required />
      <input value={signalType} onChange={(e) => setSignalType(e.target.value)} placeholder="spring / sos / utad" className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
      <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="触发价(可空自动取价)" type="number" step="any" className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="备注" className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
      <button type="submit" disabled={busy} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
        {busy ? '保存中…' : '保存'}
      </button>
    </form>
  )
}

function MarketFilterTabs({ value, onChange }: { value: SelfHostMarketFilter; onChange: (next: SelfHostMarketFilter) => void }) {
  const tabs: Array<[SelfHostMarketFilter, string]> = [['all', '全部'], ['us', '美股'], ['crypto', '加密']]
  return (
    <div className="flex gap-1 rounded-md border border-border p-0.5">
      {tabs.map(([key, label]) => (
        <button
          key={key}
          type="button"
          onClick={() => onChange(key)}
          className={`rounded px-2.5 py-1 text-xs font-medium ${value === key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
