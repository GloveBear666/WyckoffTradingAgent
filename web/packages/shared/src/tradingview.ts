/**
 * TradingView market data engine for US Equities & Cryptocurrencies (excludes China A-shares).
 * Uses TradingView Scanner HTTP API + Symbol Search API + WebSocket OHLCV bars with optional
 * TradingView subscriber credentials (sessionid / sessionid_sign / authToken).
 */

export type TradingViewMarket = 'us' | 'crypto'

export interface TradingViewBar {
  timestamp: number
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount?: number
  pct_chg?: number
}

export interface TradingViewQuote {
  symbol: string
  name: string
  market: TradingViewMarket
  open: number | null
  high: number | null
  low: number | null
  close: number | null
  changePct: number | null
  volume: number | null
  amount: number | null
}

export interface TradingViewSearchItem {
  code: string
  symbol: string
  ticker: string
  exchange: string
  name: string
  market: TradingViewMarket
  assetType: string
  currency: string
}

export interface TradingViewAuthConfig {
  sessionId?: string
  sessionIdSign?: string
  authToken?: string
}

export const TV_SCANNER_AMERICA = 'https://scanner.tradingview.com/america/scan'
export const TV_SCANNER_CRYPTO = 'https://scanner.tradingview.com/crypto/scan'
export const TV_SYMBOL_SEARCH = 'https://symbol-search.tradingview.com/symbol_search/v3/'
export const TV_WS_URL = 'wss://data.tradingview.com/socket.io/websocket?from=chart%2F&type=chart'
const TV_ORIGIN = 'https://www.tradingview.com'
const TV_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36'

const CN_EXCHANGES = new Set(['SSE', 'SZSE', 'BSE', 'SHSE', 'SH', 'SZ', 'BJ', 'HKEX', 'HK'])
const US_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'BATS', 'CBOE', 'TVC', 'SP', 'DJ'])
const CRYPTO_EXCHANGES = new Set([
  'BINANCE', 'COINBASE', 'BYBIT', 'OKX', 'KRAKEN', 'BITSTAMP', 'BITFINEX', 'KUCOIN', 'CRYPTOCAP',
  'MEXC', 'GATEIO', 'DERIBIT', 'HTX', 'BITGET', 'CRYPTO',
])
const KNOWN_CRYPTO_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'ADA', 'DOGE', 'AVAX', 'DOT', 'LINK', 'LTC', 'BCH',
  'SUI', 'TON', 'TRX', 'ARB', 'OP', 'ATOM', 'UNI', 'NEAR', 'APT', 'FIL', 'PEPE', 'SHIB',
  'AAVE', 'HYPE', 'TAO', 'RENDER', 'MATIC', 'POL', 'ICP', 'ETC', 'XLM', 'HBAR', 'INJ',
])
const US_EXCHANGE_HINTS: Record<string, string> = {
  SPY: 'AMEX', IWM: 'AMEX', DIA: 'AMEX', GLD: 'AMEX', SLV: 'AMEX', XLK: 'AMEX', XLF: 'AMEX',
  XLE: 'AMEX', XLV: 'AMEX', TLT: 'NASDAQ', QQQ: 'NASDAQ', TQQQ: 'NASDAQ',
  AAPL: 'NASDAQ', MSFT: 'NASDAQ', NVDA: 'NASDAQ', AMZN: 'NASDAQ', GOOGL: 'NASDAQ', GOOG: 'NASDAQ',
  META: 'NASDAQ', TSLA: 'NASDAQ', AVGO: 'NASDAQ', AMD: 'NASDAQ', NFLX: 'NASDAQ', COST: 'NASDAQ',
  COIN: 'NASDAQ', MSTR: 'NASDAQ', PLTR: 'NASDAQ',
  'BRK.B': 'NYSE', JPM: 'NYSE', V: 'NYSE', MA: 'NYSE', UNH: 'NYSE', XOM: 'NYSE', WMT: 'NYSE',
  LLY: 'NYSE', ORCL: 'NYSE', CRM: 'NYSE', TSM: 'NYSE', BABA: 'NYSE',
  VIX: 'TVC', DXY: 'TVC', US10Y: 'TVC', SPX: 'SP', NDX: 'NASDAQ',
}
const INTERVAL_MAP: Record<string, string> = {
  '1m': '1', '1': '1', '3m': '3', '5m': '5', '5': '5', '15m': '15', '15': '15',
  '30m': '30', '30': '30', '60m': '60', '1h': '60', '60': '60', '2h': '120', '4h': '240',
  '1d': '1D', d: '1D', '1D': '1D', '1w': '1W', w: '1W', '1W': '1W', '1M': '1M',
}
const CN_ASHARE_RE = /^(?:\d{6}(?:\.(?:SH|SZ|BJ))?|(?:SSE|SZSE|BSE):\d{6})$/i

let cachedAuth: { key: string; token: string; expiresAt: number } | null = null

export function isCnAshareSymbol(raw: string): boolean {
  const text = String(raw || '').trim().toUpperCase()
  if (!text) return false
  if (CN_ASHARE_RE.test(text)) return true
  if (text.includes(':') && CN_EXCHANGES.has(text.split(':', 1)[0] || '')) return true
  return /\.(SH|SZ|BJ|HK)$/.test(text)
}

export function assertSupportedTvSymbol(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) throw new Error('Symbol is required')
  if (isCnAshareSymbol(text)) {
    throw new Error(`当前系统仅支持美股与加密货币，已排除中国 A 股/港股标的: ${text}`)
  }
  return text
}

export function detectTradingViewMarket(raw: string): TradingViewMarket {
  const text = assertSupportedTvSymbol(raw).toUpperCase()
  if (text.includes(':')) {
    const ex = text.split(':', 1)[0] || ''
    return CRYPTO_EXCHANGES.has(ex) ? 'crypto' : 'us'
  }
  if (text.endsWith('.CRYPTO') || text.includes('/') || text.endsWith('-USD') || text.endsWith('-USDT')) return 'crypto'
  if (text.endsWith('.US')) return 'us'
  if (KNOWN_CRYPTO_BASES.has(text)) return 'crypto'
  if (text.length >= 6 && /(USDT|USDC|BUSD)$/.test(text)) return 'crypto'
  return 'us'
}

export function normalizeTradingViewSymbol(raw: string): string {
  const text = assertSupportedTvSymbol(raw).toUpperCase().replace(/\s+/g, '')
  if (text.includes(':')) return text
  const market = detectTradingViewMarket(text)
  if (market === 'crypto') {
    const clean = text.endsWith('.CRYPTO') ? text.slice(0, -7) : text
    if (clean.includes('-')) {
      const [base, quote] = clean.split('-', 2)
      return quote === 'USD' ? `COINBASE:${base}USD` : `BINANCE:${base}${quote}`
    }
    if (clean.includes('/')) {
      const [base, quote] = clean.split('/', 2)
      return `BINANCE:${base}${quote}`
    }
    return KNOWN_CRYPTO_BASES.has(clean) ? `BINANCE:${clean}USDT` : `BINANCE:${clean}`
  }
  const ticker = text.endsWith('.US') ? text.slice(0, -3) : text
  const exchange = US_EXCHANGE_HINTS[ticker] || 'NASDAQ'
  return `${exchange}:${ticker}`
}

export async function resolveTradingViewAuthToken(
  auth: TradingViewAuthConfig = {},
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<string> {
  if (auth.authToken?.trim()) return auth.authToken.trim()
  const sid = auth.sessionId?.trim() || ''
  const sign = auth.sessionIdSign?.trim() || ''
  if (!sid) return 'unauthorized_user_token'

  const cacheKey = `${sid}:${sign}`
  if (cachedAuth && cachedAuth.key === cacheKey && Date.now() < cachedAuth.expiresAt) {
    return cachedAuth.token
  }
  try {
    const cookie = sign ? `sessionid=${sid}; sessionid_sign=${sign}` : `sessionid=${sid}`
    const resp = await fetcher(`${TV_ORIGIN}/chart/`, {
      headers: { 'User-Agent': TV_UA, Cookie: cookie },
      signal: AbortSignal.timeout(15_000),
    })
    const html = await resp.text()
    const match = html.match(/"auth_token"\s*:\s*"([^"]+)"/)
    if (match?.[1]) {
      cachedAuth = { key: cacheKey, token: match[1], expiresAt: Date.now() + 30 * 60_000 }
      return match[1]
    }
  } catch {
    // Fall back to public token when cookie exchange fails.
  }
  return 'unauthorized_user_token'
}

export function packTvMessage(payload: string): string {
  return `~m~${payload.length}~m~${payload}`
}

export function unpackTvMessages(raw: string): string[] {
  const frames: string[] = []
  let idx = 0
  while (idx < raw.length) {
    if (!raw.startsWith('~m~', idx)) break
    const sep = raw.indexOf('~m~', idx + 3)
    if (sep === -1) break
    const len = Number(raw.slice(idx + 3, sep))
    if (!Number.isFinite(len) || len < 0) break
    const start = sep + 3
    frames.push(raw.slice(start, start + len))
    idx = start + len
  }
  return frames
}

function tvPacket(method: string, params: unknown[]): string {
  return packTvMessage(JSON.stringify({ m: method, p: params }))
}

function extractTvBars(pkt: Record<string, unknown>): number[][] {
  if (pkt.m !== 'timescale_update' && pkt.m !== 'du') return []
  const params = pkt.p
  if (!Array.isArray(params) || params.length < 2 || !params[1] || typeof params[1] !== 'object') return []
  for (const series of Object.values(params[1] as Record<string, unknown>)) {
    if (series && typeof series === 'object' && Array.isArray((series as { s?: unknown }).s)) {
      const items = (series as { s: Array<{ v?: unknown }> }).s
      const rows = items.map((it) => it?.v).filter((v): v is number[] => Array.isArray(v) && v.length >= 5)
      if (rows.length > 0) return rows
    }
  }
  return []
}

function formatTvBars(rows: number[][], intraday: boolean): TradingViewBar[] {
  const sorted = [...rows].sort((a, b) => Number(a[0]) - Number(b[0]))
  const out: TradingViewBar[] = []
  let prevClose: number | null = null
  for (const row of sorted) {
    const ts = Number(row[0]), open = Number(row[1]), high = Number(row[2]), low = Number(row[3]), close = Number(row[4])
    const rawVol = Number(row[5] ?? 0)
    const volume = Number.isFinite(rawVol) ? rawVol : 0
    if (!Number.isFinite(close) || close <= 0) continue
    const iso = new Date(ts * 1000).toISOString()
    const date = intraday ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 10)
    const pct_chg = prevClose && prevClose > 0 ? Number((((close - prevClose) / prevClose) * 100).toFixed(4)) : 0
    prevClose = close
    out.push({ timestamp: Math.round(ts * 1000), date, open, high, low, close, volume, amount: close * volume, pct_chg })
  }
  return out
}

export async function fetchTradingViewBars(opts: {
  symbol: string
  interval?: string
  bars?: number
  adjust?: 'splits' | 'dividends'
  auth?: TradingViewAuthConfig
  timeoutMs?: number
  fetcher?: typeof globalThis.fetch
}): Promise<TradingViewBar[]> {
  const tvSymbol = await resolveExactTradingViewSymbol(opts.symbol, opts.fetcher)
  const tvInterval = INTERVAL_MAP[String(opts.interval || '1D').trim()] || '1D'
  const count = Math.max(10, Math.min(Number(opts.bars || 320), 5000))
  const intraday = !['1D', '1W', '1M'].includes(tvInterval)
  const authToken = await resolveTradingViewAuthToken(opts.auth, opts.fetcher)
  const sessionId = `cs_${Math.random().toString(36).slice(2, 14)}`
  const symSpec = JSON.stringify({ symbol: tvSymbol, adjustment: opts.adjust || 'splits' })
  const timeoutMs = opts.timeoutMs ?? 15_000

  return new Promise<TradingViewBar[]>((resolve, reject) => {
    const WsCtor = globalThis.WebSocket as unknown as new (url: string, opts?: unknown) => WebSocket
    if (!WsCtor) {
      reject(new Error('Runtime WebSocket is unavailable'))
      return
    }
    const ws = new WsCtor(TV_WS_URL, { headers: { Origin: TV_ORIGIN, 'User-Agent': TV_UA } })
    let collected: number[][] = []
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { ws.close() } catch { /* ignore */ }
      fn()
    }
    const timer = setTimeout(() => {
      if (collected.length > 0) finish(() => resolve(formatTvBars(collected, intraday)))
      else finish(() => reject(new Error(`TradingView K线超时: ${tvSymbol}`)))
    }, timeoutMs)

    ws.addEventListener('open', () => {
      ws.send(tvPacket('set_auth_token', [authToken]))
      ws.send(tvPacket('chart_create_session', [sessionId, '']))
      ws.send(tvPacket('resolve_symbol', [sessionId, 'sds_sym_1', `=${symSpec}`]))
      ws.send(tvPacket('create_series', [sessionId, 'sds_1', 's1', 'sds_sym_1', tvInterval, count, '']))
    })
    ws.addEventListener('message', (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data || '')
      for (const frame of unpackTvMessages(raw)) {
        if (frame.startsWith('~h~')) {
          ws.send(packTvMessage(frame))
          continue
        }
        if (!frame.startsWith('{')) continue
        let pkt: Record<string, unknown>
        try { pkt = JSON.parse(frame) as Record<string, unknown> } catch { continue }
        if (pkt.m === 'symbol_error') {
          finish(() => reject(new Error(`TradingView 标的无效: ${tvSymbol}（请填写股票代码如 GOOGL/NVDA 而非公司名称；若为付费交易所标的请检查订阅权限）`)))
          return
        }
        const rows = extractTvBars(pkt)
        if (rows.length > 0) collected = rows
        if (pkt.m === 'series_completed') {
          finish(() => resolve(formatTvBars(collected, intraday)))
          return
        }
      }
    })
    ws.addEventListener('error', () => {
      finish(() => reject(new Error(`TradingView WebSocket 连接失败: ${tvSymbol}`)))
    })
    ws.addEventListener('close', () => {
      if (collected.length > 0) finish(() => resolve(formatTvBars(collected, intraday)))
      else finish(() => reject(new Error(`TradingView 未返回 ${tvSymbol} 数据`)))
    })
  })
}

async function resolveExactTradingViewSymbol(
  raw: string,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<string> {
  const clean = assertSupportedTvSymbol(raw).toUpperCase().replace(/\s+/g, '')
  if (clean.includes(':')) return clean
  const market = detectTradingViewMarket(clean)
  if (market === 'crypto') return normalizeTradingViewSymbol(clean)
  const ticker = clean.endsWith('.US') ? clean.slice(0, -3) : clean
  if (US_EXCHANGE_HINTS[ticker]) return `${US_EXCHANGE_HINTS[ticker]}:${ticker}`
  try {
    const items = await searchTradingViewSymbols(ticker, 6, fetcher)
    const exact = items.find((item) => item.market === 'us' && item.ticker === ticker)
    if (exact) return exact.symbol
  } catch {
    // Fallback to default exchange hint.
  }
  return `NASDAQ:${ticker}`
}

async function scannerPost(
  url: string,
  payload: Record<string, unknown>,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<Array<{ s?: string; d?: unknown[] }>> {
  const resp = await fetcher(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: TV_ORIGIN, 'User-Agent': TV_UA },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  })
  if (!resp.ok) throw new Error(`TradingView Scanner HTTP ${resp.status}`)
  const json = (await resp.json()) as { data?: Array<{ s?: string; d?: unknown[] }> }
  return Array.isArray(json.data) ? json.data : []
}

function numOrNull(v: unknown): number | null {
  const n = Number(v)
  return v != null && v !== '' && Number.isFinite(n) ? n : null
}

function usCandidateSymbols(raw: string): { canonical: string; candidates: string[] } {
  const text = raw.trim().toUpperCase().replace(/\s+/g, '')
  const canonical = normalizeTradingViewSymbol(text)
  if (text.includes(':')) return { canonical, candidates: [canonical] }
  const ticker = text.endsWith('.US') ? text.slice(0, -3) : text
  if (US_EXCHANGE_HINTS[ticker]) return { canonical, candidates: [canonical] }
  return { canonical, candidates: [`NASDAQ:${ticker}`, `NYSE:${ticker}`, `AMEX:${ticker}`] }
}

export async function fetchTradingViewQuotes(
  symbols: string[],
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<Record<string, TradingViewQuote>> {
  const usTickerSet = new Set<string>()
  const cryptoTickerSet = new Set<string>()
  const usAliases: Array<{ canonical: string; candidates: string[] }> = []
  for (const raw of symbols) {
    if (!raw.trim() || isCnAshareSymbol(raw)) continue
    const tvSym = normalizeTradingViewSymbol(raw)
    if (detectTradingViewMarket(tvSym) === 'crypto') {
      cryptoTickerSet.add(tvSym)
    } else {
      const entry = usCandidateSymbols(raw)
      usAliases.push(entry)
      for (const candidate of entry.candidates) usTickerSet.add(candidate)
    }
  }
  const cols = ['name', 'description', 'open', 'high', 'low', 'close', 'change', 'volume', 'Value.Traded']
  const out: Record<string, TradingViewQuote> = {}
  const jobs: Array<[string, string[], TradingViewMarket]> = [
    [TV_SCANNER_AMERICA, Array.from(usTickerSet), 'us'],
    [TV_SCANNER_CRYPTO, Array.from(cryptoTickerSet), 'crypto'],
  ]
  await Promise.all(jobs.map(async ([url, tickers, market]) => {
    if (tickers.length === 0) return
    const rows = await scannerPost(url, { symbols: { tickers }, columns: cols }, fetcher)
    for (const row of rows) {
      const sym = String(row.s || '')
      const d = row.d || []
      if (!sym || d.length < cols.length) continue
      out[sym] = {
        symbol: sym,
        name: String(d[1] || d[0] || sym),
        market,
        open: numOrNull(d[2]),
        high: numOrNull(d[3]),
        low: numOrNull(d[4]),
        close: numOrNull(d[5]),
        changePct: numOrNull(d[6]),
        volume: numOrNull(d[7]),
        amount: numOrNull(d[8]),
      }
    }
  }))
  for (const { canonical, candidates } of usAliases) {
    if (out[canonical]) continue
    const hit = candidates.map((sym) => out[sym]).find(Boolean)
    if (hit) out[canonical] = hit
  }
  return out
}

export async function fetchTradingViewFundamentals(
  rawSymbol: string,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<Record<string, unknown> | null> {
  const tvSym = await resolveExactTradingViewSymbol(rawSymbol, fetcher)
  const market = detectTradingViewMarket(tvSym)
  if (market === 'crypto') {
    const cols = ['close', 'change', 'volume', '24h_vol|5', 'market_cap_calc', 'RSI', 'Volatility.D']
    const rows = await scannerPost(TV_SCANNER_CRYPTO, { symbols: { tickers: [tvSym] }, columns: cols }, fetcher)
    const d = rows[0]?.d
    if (!d) return null
    return {
      symbol: tvSym,
      market: 'crypto',
      close: numOrNull(d[0]),
      change_pct: numOrNull(d[1]),
      volume_24h: numOrNull(d[3]) ?? numOrNull(d[2]),
      market_cap: numOrNull(d[4]),
      rsi: numOrNull(d[5]),
      volatility_d: numOrNull(d[6]),
    }
  }
  const cols = [
    'description', 'sector', 'industry', 'market_cap_basic', 'return_on_equity',
    'earnings_per_share_basic_ttm', 'price_earnings_ttm', 'total_revenue_yoy_growth_ttm',
    'net_income_yoy_growth_ttm', 'gross_margin_ttm', 'net_margin_ttm',
    'debt_to_equity', 'free_cash_flow_margin_ttm',
  ]
  const rows = await scannerPost(TV_SCANNER_AMERICA, { symbols: { tickers: [tvSym] }, columns: cols }, fetcher)
  const d = rows[0]?.d
  if (!d) return null
  return {
    symbol: tvSym,
    market: 'us',
    name: String(d[0] || tvSym),
    sector: String(d[1] || ''),
    industry: String(d[2] || ''),
    market_cap: numOrNull(d[3]),
    roe: numOrNull(d[4]),
    eps_basic: numOrNull(d[5]),
    pe_ttm: numOrNull(d[6]),
    revenue_yoy: numOrNull(d[7]),
    net_income_yoy: numOrNull(d[8]),
    gross_margin: numOrNull(d[9]),
    net_margin: numOrNull(d[10]),
    debt_to_asset_ratio: numOrNull(d[11]),
    operating_cash_to_revenue: numOrNull(d[12]),
  }
}

export async function fetchTradingViewOverview(
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<{ tradeDate: string; source: 'tradingview'; benchmarks: TradingViewQuote[] }> {
  const symbols = ['AMEX:SPY', 'NASDAQ:QQQ', 'AMEX:IWM', 'TVC:VIX', 'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'CRYPTOCAP:TOTAL']
  const map = await fetchTradingViewQuotes(symbols, fetcher)
  return {
    tradeDate: new Date().toISOString().slice(0, 10),
    source: 'tradingview',
    benchmarks: symbols.map((sym) => map[sym]).filter((item): item is TradingViewQuote => Boolean(item)),
  }
}

export async function searchTradingViewSymbols(
  query: string,
  limit = 10,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<TradingViewSearchItem[]> {
  const q = String(query || '').trim()
  if (!q) return []
  const params = new URLSearchParams({ text: q, hl: '0', lang: 'en', domain: 'production' })
  const resp = await fetcher(`${TV_SYMBOL_SEARCH}?${params}`, {
    headers: { Origin: TV_ORIGIN, 'User-Agent': TV_UA },
    signal: AbortSignal.timeout(15_000),
  })
  if (!resp.ok) throw new Error(`TradingView search HTTP ${resp.status}`)
  const payload = (await resp.json()) as { symbols?: Array<Record<string, unknown>> }
  const out: TradingViewSearchItem[] = []
  for (const item of payload.symbols || []) {
    const exchange = String(item.exchange || '').toUpperCase()
    const ticker = String(item.symbol || '').toUpperCase()
    const assetType = String(item.type || '').toLowerCase()
    if (!ticker || CN_EXCHANGES.has(exchange)) continue
    let market: TradingViewMarket | null = null
    if (assetType === 'crypto' || CRYPTO_EXCHANGES.has(exchange)) market = 'crypto'
    else if (US_EXCHANGES.has(exchange) && ['stock', 'fund', 'dr', 'index'].includes(assetType)) market = 'us'
    if (!market) continue
    const symbol = exchange ? `${exchange}:${ticker}` : ticker
    out.push({
      code: symbol,
      symbol,
      ticker,
      exchange,
      name: String(item.description || ticker),
      market,
      assetType,
      currency: String(item.currency_code || 'USD'),
    })
    if (out.length >= limit) break
  }
  return out
}
