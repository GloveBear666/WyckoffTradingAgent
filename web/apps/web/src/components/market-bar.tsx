import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { apiFetch } from '@/lib/api-url'
import { formatSignedPercent } from '@/lib/format'

interface BenchmarkQuote {
  symbol: string
  name: string
  market: 'us' | 'crypto'
  close: number | null
  changePct: number | null
}

interface OverviewDerived {
  yield_spread_10y_2y_bps?: number | null
  hyg_lqd_ratio?: number | null
  btc_perp_basis_pct?: number | null
}

interface MarketOverviewResponse {
  tradeDate: string
  source: string
  benchmarks: BenchmarkQuote[]
  macro?: BenchmarkQuote[]
  cryptoStructure?: BenchmarkQuote[]
  derived?: OverviewDerived
}

const SHORT_LABELS: Record<string, string> = {
  'AMEX:SPY': 'SPY',
  'NASDAQ:QQQ': 'QQQ',
  'AMEX:IWM': 'IWM',
  'TVC:VIX': 'VIX',
  'BINANCE:BTCUSDT': 'BTC',
  'BINANCE:ETHUSDT': 'ETH',
  'CRYPTOCAP:TOTAL': 'TOTAL',
  'NYSE:TRIN': 'TRIN',
  'TVC:DXY': 'DXY',
  'TVC:US10Y': 'US10Y',
  'TVC:US02Y': 'US02Y',
  'AMEX:HYG': 'HYG',
  'AMEX:LQD': 'LQD',
  'NASDAQ:TLT': 'TLT',
  'AMEX:GLD': 'GLD',
  'TVC:USOIL': 'OIL',
  'BINANCE:BTCUSDT.P': 'BTC.P',
  'CRYPTOCAP:TOTAL2': 'TOTAL2',
  'CRYPTOCAP:TOTAL3': 'TOTAL3',
  'CRYPTOCAP:BTC.D': 'BTC.D',
  'CRYPTOCAP:ETH.D': 'ETH.D',
  'CRYPTOCAP:USDT.D': 'USDT.D',
}

async function fetchOverview(): Promise<MarketOverviewResponse | null> {
  const resp = await apiFetch('/api/market/overview').catch(() => null)
  if (!resp?.ok) return null
  const data = (await resp.json().catch(() => null)) as MarketOverviewResponse | null
  return data && Array.isArray(data.benchmarks) && data.benchmarks.length > 0 ? data : null
}

function QuoteChip({ item }: { item: BenchmarkQuote }) {
  if (item.close == null) return null
  const label = SHORT_LABELS[item.symbol] || item.symbol
  const pct = item.changePct ?? 0
  const inverseTone = item.symbol === 'TVC:VIX' || item.symbol === 'CRYPTOCAP:USDT.D'
  const toneClass = (inverseTone ? pct <= 0 : pct >= 0) ? 'text-up' : 'text-down'
  const value = item.close >= 1e9
    ? `${(item.close / 1e9).toFixed(0)}B`
    : item.close.toFixed(item.close >= 1000 ? 0 : (item.close >= 10 ? 2 : 3))
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium">{value}</span>
      <span className={`text-xs font-medium ${toneClass}`}>{formatSignedPercent(pct)}</span>
    </div>
  )
}

function ExpandedMacroStrip({ macro, cryptoStructure, derived }: { macro: BenchmarkQuote[]; cryptoStructure: BenchmarkQuote[]; derived?: OverviewDerived }) {
  const derivedChips = [
    derived?.yield_spread_10y_2y_bps != null ? `10Y-2Y利差 ${derived.yield_spread_10y_2y_bps}bps` : '',
    derived?.hyg_lqd_ratio != null ? `HYG/LQD ${derived.hyg_lqd_ratio}` : '',
    derived?.btc_perp_basis_pct != null ? `BTC基差 ${derived.btc_perp_basis_pct >= 0 ? '+' : ''}${derived.btc_perp_basis_pct}%` : '',
  ].filter(Boolean)
  return (
    <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
      {macro.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-[11px] font-medium text-muted-foreground">宏观/宽度</span>
          {macro.map((item) => <QuoteChip key={item.symbol} item={item} />)}
        </div>
      )}
      {cryptoStructure.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-[11px] font-medium text-muted-foreground">加密结构</span>
          {cryptoStructure.map((item) => <QuoteChip key={item.symbol} item={item} />)}
          {derivedChips.map((chip) => (
            <span key={chip} className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">{chip}</span>
          ))}
        </div>
      )}
    </div>
  )
}

export function MarketBar() {
  const [expanded, setExpanded] = useState(false)
  const { data } = useQuery({
    queryKey: ['tv-market-overview'],
    queryFn: fetchOverview,
    refetchInterval: 60_000,
  })
  if (!data) return null
  const macro = data.macro ?? []
  const cryptoStructure = data.cryptoStructure ?? []
  const hasExtra = macro.length > 0 || cryptoStructure.length > 0

  return (
    <div className="shrink-0 border-b border-border bg-background px-6 py-2.5">
      <div className="flex flex-wrap items-center gap-4">
        <span className="inline-flex items-center rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
          TradingView · US &amp; Crypto
        </span>
        {data.benchmarks.map((item) => <QuoteChip key={item.symbol} item={item} />)}
        <div className="ml-auto flex items-center gap-2">
          {hasExtra && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              宏观/加密结构 {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          )}
          <span className="text-[11px] text-muted-foreground">{data.tradeDate}</span>
        </div>
      </div>
      {expanded && hasExtra && <ExpandedMacroStrip macro={macro} cryptoStructure={cryptoStructure} derived={data.derived} />}
    </div>
  )
}
