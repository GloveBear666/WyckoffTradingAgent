import { apiUrl, getSelfHostAuthToken, selfHostAuthHeaders } from './api-url'

export type SearchMarket = 'us' | 'crypto'

export interface StockSearchResult {
  analysisCode: string
  symbol: string
  code: string
  name: string
  market: SearchMarket
  assetType: string
  aliases: string[]
}

const MARKET_LABELS: Record<SearchMarket, string> = {
  us: 'US Stock',
  crypto: 'Crypto',
}

const BUILTIN_DEFAULTS: StockSearchResult[] = [
  { analysisCode: 'NASDAQ:AAPL', symbol: 'NASDAQ:AAPL', code: 'AAPL', name: 'Apple Inc.', market: 'us', assetType: 'stock', aliases: ['AAPL.US', '苹果'] },
  { analysisCode: 'NASDAQ:NVDA', symbol: 'NASDAQ:NVDA', code: 'NVDA', name: 'NVIDIA Corporation', market: 'us', assetType: 'stock', aliases: ['NVDA.US', '英伟达'] },
  { analysisCode: 'NASDAQ:MSFT', symbol: 'NASDAQ:MSFT', code: 'MSFT', name: 'Microsoft Corporation', market: 'us', assetType: 'stock', aliases: ['MSFT.US', '微软'] },
  { analysisCode: 'NASDAQ:META', symbol: 'NASDAQ:META', code: 'META', name: 'Meta Platforms, Inc.', market: 'us', assetType: 'stock', aliases: ['META.US'] },
  { analysisCode: 'NASDAQ:TSLA', symbol: 'NASDAQ:TSLA', code: 'TSLA', name: 'Tesla, Inc.', market: 'us', assetType: 'stock', aliases: ['TSLA.US', '特斯拉'] },
  { analysisCode: 'AMEX:SPY', symbol: 'AMEX:SPY', code: 'SPY', name: 'SPDR S&P 500 ETF Trust', market: 'us', assetType: 'fund', aliases: ['SP500', '标普'] },
  { analysisCode: 'NASDAQ:QQQ', symbol: 'NASDAQ:QQQ', code: 'QQQ', name: 'Invesco QQQ Trust', market: 'us', assetType: 'fund', aliases: ['纳指', 'NDX'] },
  { analysisCode: 'BINANCE:BTCUSDT', symbol: 'BINANCE:BTCUSDT', code: 'BTCUSDT', name: 'Bitcoin / TetherUS', market: 'crypto', assetType: 'crypto', aliases: ['BTC', 'BTC-USD', '比特币'] },
  { analysisCode: 'BINANCE:ETHUSDT', symbol: 'BINANCE:ETHUSDT', code: 'ETHUSDT', name: 'Ethereum / TetherUS', market: 'crypto', assetType: 'crypto', aliases: ['ETH', 'ETH-USD', '以太坊'] },
  { analysisCode: 'BINANCE:SOLUSDT', symbol: 'BINANCE:SOLUSDT', code: 'SOLUSDT', name: 'Solana / TetherUS', market: 'crypto', assetType: 'crypto', aliases: ['SOL', 'SOL-USD'] },
]

export function marketLabel(market: SearchMarket): string {
  return MARKET_LABELS[market] || market.toUpperCase()
}

export function resetStockSearchCacheForTest(): void {
  // No static cache to clear; search queries live TradingView endpoint.
}

export async function searchStocks(query: string, limit = 8): Promise<StockSearchResult[]> {
  const q = query.trim()
  if (!q) return BUILTIN_DEFAULTS.slice(0, limit)

  try {
    const params = new URLSearchParams({ q, limit: String(limit) })
    const url = apiUrl(`/api/market/search?${params}`)
    const resp = getSelfHostAuthToken()
      ? await fetch(url, { headers: selfHostAuthHeaders() })
      : await fetch(url)
    if (resp.ok) {
      const payload = (await resp.json()) as {
        items?: Array<{
          code?: string
          symbol?: string
          ticker?: string
          name?: string
          market?: SearchMarket
          assetType?: string
        }>
      }
      const rows = (payload.items || [])
        .filter((item) => item.market === 'us' || item.market === 'crypto')
        .map((item): StockSearchResult => {
          const symbol = String(item.symbol || item.code || '').toUpperCase()
          const code = String(item.ticker || symbol.split(':')[1] || symbol).toUpperCase()
          return {
            analysisCode: symbol,
            symbol,
            code,
            name: String(item.name || code),
            market: item.market as SearchMarket,
            assetType: String(item.assetType || 'stock'),
            aliases: [],
          }
        })
      if (rows.length > 0) return rows.slice(0, limit)
    }
  } catch {
    // Fallback to local US/Crypto defaults if API is unreachable.
  }

  const upper = q.toUpperCase()
  return BUILTIN_DEFAULTS.filter((item) =>
    item.code.includes(upper)
    || item.symbol.includes(upper)
    || item.name.toUpperCase().includes(upper)
    || item.aliases.some((alias) => alias.toUpperCase().includes(upper)),
  ).slice(0, limit)
}

export async function resolveStockQuery(query: string): Promise<StockSearchResult | null> {
  const [first] = await searchStocks(query, 1)
  return first ?? null
}
