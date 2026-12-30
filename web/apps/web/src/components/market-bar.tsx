import { useQuery } from '@tanstack/react-query'
import { apiUrl } from '@/lib/api-url'
import { formatSignedPercent } from '@/lib/format'

interface BenchmarkQuote {
  symbol: string
  name: string
  market: 'us' | 'crypto'
  close: number | null
  changePct: number | null
}

interface MarketOverviewResponse {
  tradeDate: string
  source: string
  benchmarks: BenchmarkQuote[]
}

const SHORT_LABELS: Record<string, string> = {
  'AMEX:SPY': 'SPY',
  'NASDAQ:QQQ': 'QQQ',
  'AMEX:IWM': 'IWM',
  'TVC:VIX': 'VIX',
  'BINANCE:BTCUSDT': 'BTC',
  'BINANCE:ETHUSDT': 'ETH',
}

async function fetchOverview(): Promise<MarketOverviewResponse | null> {
  const resp = await fetch(apiUrl('/api/market/overview')).catch(() => null)
  if (!resp?.ok) return null
  const data = (await resp.json().catch(() => null)) as MarketOverviewResponse | null
  return data && Array.isArray(data.benchmarks) && data.benchmarks.length > 0 ? data : null
}

export function MarketBar() {
  const { data } = useQuery({
    queryKey: ['tv-market-overview'],
    queryFn: fetchOverview,
    refetchInterval: 60_000,
  })

  if (!data) return null

  return (
    <div className="shrink-0 border-b border-border bg-background px-6 py-2.5">
      <div className="flex flex-wrap items-center gap-4">
        <span className="inline-flex items-center rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
          TradingView · US &amp; Crypto
        </span>

        {data.benchmarks.map((item) => {
          if (item.close == null) return null
          const label = SHORT_LABELS[item.symbol] || item.symbol
          const pct = item.changePct ?? 0
          const isVix = item.symbol === 'TVC:VIX'
          const toneClass = (isVix ? pct <= 0 : pct >= 0) ? 'text-up' : 'text-down'
          const digits = item.close >= 1000 ? 0 : 2
          return (
            <div key={item.symbol} className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">{label}</span>
              <span className="text-sm font-medium">{item.close.toFixed(digits)}</span>
              <span className={`text-xs font-medium ${toneClass}`}>
                {formatSignedPercent(pct)}
              </span>
            </div>
          )
        })}

        <span className="ml-auto text-[11px] text-muted-foreground">{data.tradeDate}</span>
      </div>
    </div>
  )
}
