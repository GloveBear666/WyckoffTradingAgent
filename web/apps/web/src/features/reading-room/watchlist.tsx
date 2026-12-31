import { useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  BellPlus,
  Clock,
  Crosshair,
  FileText,
  Loader2,
  MessageSquareText,
  Minus,
  Plus,
  ShieldAlert,
  Trash2,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react'

import { StockSearchBox, useStockSearch } from '@/components/stock-search-box'
import { financialValueClass } from '@/lib/financial-colors'
import { formatSignedPercent, isFiniteNumber } from '@/lib/format'

import type { MarketWatchQuote, MarketWatchSnapshot, PinStockInput, WatchItem } from './types'
import {
  WATCHLIST_LIMIT,
  findWatchQuote,
  formatWatchPrice,
  formatWatchTimestamp,
  formatWatchVolume,
  resolveManualWatchTarget,
  summarizeWatchlistQuotes,
} from './watchlist-state'

export function WatchlistPanelView({
  watchlist,
  marketWatch,
  onAdd,
  onRemove,
  onStart,
}: {
  watchlist: WatchItem[]
  marketWatch: MarketWatchSnapshot | null
  onAdd: (item: PinStockInput) => void
  onRemove: (code: string) => void
  onStart: (value: string) => void
}) {
  return (
    <section className="flex min-h-full w-full flex-1 flex-col rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
      <WatchlistHeader
        count={watchlist.length}
        onAdd={onAdd}
        onReview={() => onStart(buildWatchlistReviewPrompt(watchlist))}
      />
      <WatchlistBody watchlist={watchlist} marketWatch={marketWatch} onRemove={onRemove} onStart={onStart} />
    </section>
  )
}

function WatchlistHeader({
  count,
  onAdd,
  onReview,
}: {
  count: number
  onAdd: (item: PinStockInput) => void
  onReview: () => void
}) {
  return (
    <header className="mb-4 space-y-4 border-b border-border/60 pb-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">观察篮</h2>
            <span className="rounded-full bg-muted px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-muted-foreground">
              {count}/{WATCHLIST_LIMIT}
            </span>
          </div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            可手动添加美股/加密货币，或从候选、诊断和策略卡里沉淀标的；全部字段完整展开，不做省略截断。
          </p>
        </div>
        <button
          type="button"
          onClick={onReview}
          disabled={count === 0}
          className="inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-background px-3.5 text-xs font-semibold text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary disabled:cursor-not-allowed disabled:opacity-45"
        >
          <MessageSquareText size={14} />
          复盘观察篮
        </button>
      </div>
      <ManualAddWatchItem onAdd={onAdd} />
    </header>
  )
}

function ManualAddWatchItem({ onAdd }: { onAdd: (item: PinStockInput) => void }) {
  const search = useStockSearch('analysis')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')

  async function handleAdd() {
    if (adding) return
    setAdding(true)
    setError('')
    try {
      const resolved = await resolveManualWatchTarget(search.symbol, search.selectedStock)
      if (!resolved.ok) {
        setError(resolved.error)
        return
      }
      onAdd({ code: resolved.code, name: resolved.name, reason: '', source: '手动添加' })
      search.setSymbol('')
      search.setSelectedStock(null)
      search.setSearchOpen(false)
    } finally {
      setAdding(false)
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <StockSearchBox
          search={search}
          onSubmit={() => void handleAdd()}
          onClearError={() => setError('')}
          placeholder="输入美股或加密货币代码/名称，如 AAPL、NVDA、BTCUSDT"
          listboxId="watchlist-stock-search"
        />
        <button
          type="button"
          onClick={() => void handleAdd()}
          disabled={adding || !search.symbol.trim()}
          className="inline-flex h-[42px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
          {adding ? '添加中' : '添加标的'}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs leading-5 text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function WatchlistBody({
  watchlist,
  marketWatch,
  onRemove,
  onStart,
}: {
  watchlist: WatchItem[]
  marketWatch: MarketWatchSnapshot | null
  onRemove: (code: string) => void
  onStart: (value: string) => void
}) {
  if (watchlist.length === 0) return <EmptyWatchlist />
  return (
    <div className="flex flex-1 flex-col gap-4">
      <WatchlistSummaryStrip watchlist={watchlist} marketWatch={marketWatch} />
      {marketWatch && <MarketWatchNotice snapshot={marketWatch} />}
      <div className="flex flex-col gap-3">
        {watchlist.map((item, index) => (
          <WatchItemRow
            key={item.id}
            index={index + 1}
            item={item}
            quote={findWatchQuote(item.code, marketWatch)}
            hasSnapshot={Boolean(marketWatch)}
            onRemove={onRemove}
            onStart={onStart}
          />
        ))}
      </div>
    </div>
  )
}

function EmptyWatchlist() {
  return (
    <div className="flex min-h-[320px] flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-background/60 px-6 text-center">
      <div className="rounded-full bg-muted p-3 text-muted-foreground">
        <BellPlus size={22} />
      </div>
      <p className="mt-3 text-sm font-semibold text-foreground">还没有观察标的</p>
      <p className="mt-1 max-w-md text-xs leading-5 text-muted-foreground">
        在上方输入代码手动添加，或在对话的漏斗、诊断和策略卡里点击“观察”。
      </p>
    </div>
  )
}

function WatchlistSummaryStrip({
  watchlist,
  marketWatch,
}: {
  watchlist: WatchItem[]
  marketWatch: MarketWatchSnapshot | null
}) {
  const stats = summarizeWatchlistQuotes(watchlist, marketWatch)
  const quoteLabel = !marketWatch
    ? '待读盘刷新'
    : marketWatch.state === 'ready'
      ? `${stats.readyCount}/${marketWatch.requestedCodes.length} 已更新`
      : '暂不可用'
  const quoteSub = !marketWatch
    ? '发起一次读盘后自动拉取'
    : marketWatch.state === 'ready'
      ? `${marketWatch.fromCache ? '浏览器缓存' : 'TradingView'} · 不写库`
      : '本轮未能取得最新报价'
  const breadthBasis = stats.basis === 'live' ? '按最新行情' : stats.basis === 'snapshot' ? '按入选涨跌' : '暂无涨跌数据'

  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
      <SummaryStat
        label="观察标的"
        value={`${watchlist.length} / ${WATCHLIST_LIMIT}`}
        detail={watchlist.length >= WATCHLIST_LIMIT ? '已达容量上限' : `剩余 ${WATCHLIST_LIMIT - watchlist.length} 个空位`}
      />
      <SummaryStat
        label="临时行情"
        value={quoteLabel}
        valueClass={marketWatch?.state === 'unavailable' ? 'text-amber-700 dark:text-amber-200' : 'text-foreground'}
        detail={quoteSub}
      />
      <SummaryStat
        label="涨跌分布"
        value={
          stats.basis === 'none' ? (
            '--'
          ) : (
            <span className="inline-flex flex-wrap items-center gap-x-2">
              <span className="text-up">{stats.upCount} 涨</span>
              <span className="text-down">{stats.downCount} 跌</span>
              {stats.flatCount > 0 && <span className="text-muted-foreground">{stats.flatCount} 平</span>}
            </span>
          )
        }
        detail={breadthBasis}
      />
      <SummaryStat
        label="行情快照时间"
        value={marketWatch ? formatWatchTimestamp(marketWatch.fetchedAt) : '尚未拉取'}
        detail={marketWatch?.source === 'tradingview' ? '来源：TradingView' : '发起读盘时同步'}
      />
    </div>
  )
}

function SummaryStat({
  label,
  value,
  detail,
  valueClass = 'text-foreground',
}: {
  label: string
  value: ReactNode
  detail: string
  valueClass?: string
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className={`mt-1 font-mono text-sm font-semibold tabular-nums break-words ${valueClass}`}>{value}</div>
      <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground break-words">{detail}</div>
    </div>
  )
}

function MarketWatchNotice({ snapshot }: { snapshot: MarketWatchSnapshot }) {
  if (snapshot.state === 'ready' && !snapshot.message) return null
  return (
    <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs leading-5 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
      <p className="min-w-0 break-words">
        {snapshot.message || '临时行情暂不可用，发起一次读盘后将重新尝试刷新。'}
      </p>
    </div>
  )
}

function WatchItemRow({
  index,
  item,
  quote,
  hasSnapshot,
  onRemove,
  onStart,
}: {
  index: number
  item: WatchItem
  quote: MarketWatchQuote | null
  hasSnapshot: boolean
  onRemove: (code: string) => void
  onStart: (value: string) => void
}) {
  return (
    <article className="overflow-hidden rounded-xl border border-border bg-background transition-colors hover:border-primary/40">
      <WatchItemHeader
        index={index}
        item={item}
        quote={quote}
        hasSnapshot={hasSnapshot}
        onRemove={onRemove}
        onStart={onStart}
      />
      <WatchItemDetails item={item} />
      <WatchItemFooter item={item} />
    </article>
  )
}

function WatchItemHeader({
  index,
  item,
  quote,
  hasSnapshot,
  onRemove,
  onStart,
}: {
  index: number
  item: WatchItem
  quote: MarketWatchQuote | null
  hasSnapshot: boolean
  onRemove: (code: string) => void
  onStart: (value: string) => void
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-border/60 bg-muted/20 px-4 py-3.5 xl:flex-row xl:items-start xl:justify-between">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-muted-foreground">
            {String(index).padStart(2, '0')}
          </span>
          <span className="font-mono text-base font-bold tracking-tight text-foreground break-all">{item.code}</span>
          {item.name && <span className="text-sm font-semibold text-foreground break-words">{item.name}</span>}
        </div>
        <WatchItemMetaStrip item={item} />
      </div>
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start xl:shrink-0 xl:justify-end">
        <WatchItemQuotePanel code={item.code} quote={quote} hasSnapshot={hasSnapshot} />
        <WatchItemActions code={item.code} onReview={() => onStart(buildStockReviewPrompt(item))} onRemove={() => onRemove(item.code)} />
      </div>
    </div>
  )
}

function WatchItemMetaStrip({ item }: { item: WatchItem }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <MetaItem label="来源" value={item.source} />
      {item.phase && <MetaItem label="阶段" value={item.phase} />}
      {item.action && <MetaItem label="建议" value={item.action} tone="primary" />}
      {isFiniteNumber(item.score) && <MetaItem label="评分" value={item.score.toFixed(2)} mono />}
      {isFiniteNumber(item.changePct) && (
        <MetaItem
          label="入选涨跌"
          value={<SignedChangeValue value={item.changePct} />}
          mono
        />
      )}
    </div>
  )
}

function MetaItem({
  label,
  value,
  mono = false,
  tone = 'neutral',
}: {
  label: string
  value: ReactNode
  mono?: boolean
  tone?: 'neutral' | 'primary'
}) {
  const toneClass = tone === 'primary'
    ? 'border-primary/30 bg-primary/10 text-foreground'
    : 'border-border/80 bg-background text-foreground'
  const labelClass = tone === 'primary' ? 'text-primary' : 'text-muted-foreground'
  return (
    <span className={`inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 rounded-md border px-2 py-0.5 leading-5 break-words ${toneClass}`}>
      <span className={`text-[11px] font-medium ${labelClass}`}>{label}</span>
      <span className={mono ? 'font-mono font-semibold tabular-nums' : 'font-medium'}>{value}</span>
    </span>
  )
}

function WatchItemQuotePanel({
  code,
  quote,
  hasSnapshot,
}: {
  code: string
  quote: MarketWatchQuote | null
  hasSnapshot: boolean
}) {
  if (!quote) {
    return (
      <div className="rounded-lg border border-dashed border-border/80 bg-background/60 px-3 py-2 text-xs text-muted-foreground sm:flex-1 xl:min-w-[240px] xl:flex-none">
        {hasSnapshot ? '本轮未返回该标的临时行情' : '临时行情待读盘刷新'}
      </div>
    )
  }
  const hasPrice = isFiniteNumber(quote.price)
  const hasChange = isFiniteNumber(quote.changePct)
  return (
    <div className="space-y-1 rounded-lg border border-border/80 bg-background px-3 py-2 sm:flex-1 xl:max-w-[360px] xl:min-w-[260px] xl:flex-none">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-mono text-base font-bold tabular-nums text-foreground">
          {hasPrice ? formatWatchPrice(quote.price, code) : '暂无报价'}
        </span>
        {hasChange ? (
          <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums ${changePillClass(quote.changePct!)}`}>
            <SignedChangeValue value={quote.changePct!} />
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">涨跌 --</span>
        )}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] leading-4 text-muted-foreground tabular-nums">
        <span>昨收 <strong className="font-mono font-medium text-foreground">{isFiniteNumber(quote.previousClose) ? formatWatchPrice(quote.previousClose, code) : '--'}</strong></span>
        <span>成交量 <strong className="font-mono font-medium text-foreground">{formatWatchVolume(quote.volume)}</strong></span>
        <span>时间 <strong className="font-mono font-medium text-foreground">{formatWatchTimestamp(quote.asOf)}</strong></span>
        {quote.symbol && quote.symbol !== code && (
          <span>行情代码 <strong className="font-mono font-medium text-foreground break-all">{quote.symbol}</strong></span>
        )}
      </div>
    </div>
  )
}

function WatchItemActions({
  code,
  onReview,
  onRemove,
}: {
  code: string
  onReview: () => void
  onRemove: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        onClick={onReview}
        className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
      >
        <MessageSquareText size={13} />
        重点读盘
      </button>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`移除 ${code}`}
        title={`移除 ${code}`}
        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-transparent text-muted-foreground transition-colors hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive"
      >
        <Trash2 size={14} />
      </button>
    </div>
  )
}

function WatchItemDetails({ item }: { item: WatchItem }) {
  return (
    <div className="grid grid-cols-1 gap-3 p-4 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <DetailBlock
        label="观察理由"
        value={item.reason}
        Icon={FileText}
        className="border-border/75 bg-muted/20 lg:col-span-2 xl:col-span-1"
        labelClass="text-muted-foreground"
      />
      <DetailBlock
        label="触发条件"
        value={item.trigger}
        Icon={Crosshair}
        className="border-primary/25 border-l-[3px] border-l-primary bg-primary/[0.03] dark:bg-primary/10"
        labelClass="text-primary"
      />
      <DetailBlock
        label="失效条件"
        value={item.invalidation}
        Icon={ShieldAlert}
        className="border-amber-500/30 border-l-[3px] border-l-amber-500 bg-amber-50/70 dark:bg-amber-500/10"
        labelClass="text-amber-800 dark:text-amber-200"
      />
    </div>
  )
}

function DetailBlock({
  label,
  value,
  Icon,
  className,
  labelClass,
}: {
  label: string
  value: string
  Icon: LucideIcon
  className: string
  labelClass: string
}) {
  return (
    <div className={`rounded-lg border px-3.5 py-2.5 ${className}`}>
      <div className={`flex items-center gap-1.5 text-xs font-semibold ${labelClass}`}>
        <Icon size={13} className="shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </div>
      <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-6 text-foreground">{value}</p>
    </div>
  )
}

function WatchItemFooter({ item }: { item: WatchItem }) {
  return (
    <footer className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-border/50 bg-muted/10 px-4 py-2 text-[11px] leading-4 text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-1.5">
        <Clock size={12} className="shrink-0" aria-hidden="true" />
        <span>加入</span>
        <span className="font-mono">{formatWatchTimestamp(item.addedAt, '刚刚加入')}</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span>更新</span>
        <span className="font-mono">{formatWatchTimestamp(item.updatedAt, '刚刚更新')}</span>
      </span>
    </footer>
  )
}

function SignedChangeValue({ value }: { value: number }) {
  const Icon = value > 0 ? TrendingUp : value < 0 ? TrendingDown : Minus
  return (
    <span className={`inline-flex items-center gap-0.5 ${financialValueClass(value)}`}>
      <Icon size={12} className="shrink-0" aria-hidden="true" />
      <span>{formatSignedPercent(value)}</span>
    </span>
  )
}

function changePillClass(value: number): string {
  if (value > 0) return 'bg-up/10 text-up'
  if (value < 0) return 'bg-down/10 text-down'
  return 'bg-muted text-muted-foreground'
}

function buildWatchlistReviewPrompt(items: WatchItem[]): string {
  if (items.length === 0) return '帮我先运行漏斗选股，生成一个值得观察的股票清单。'
  const lines = items
    .slice(0, 10)
    .map((item) => `${item.code}${item.name ? ` ${item.name}` : ''}：${item.reason}；触发=${item.trigger}；失效=${item.invalidation}`)
  return `复盘我的读盘室观察篮，按优先级排序并给出今天怎么盯：\n${lines.join('\n')}`
}

function buildStockReviewPrompt(item: WatchItem): string {
  return `重点读一下 ${item.code}${item.name ? ` ${item.name}` : ''}：来源=${item.source}，观察理由=${item.reason}，触发条件=${item.trigger}，失效条件=${item.invalidation}。请结合最新市场水温和个股数据判断现在是继续观察、等待确认、试仓还是回避。`
}
