/**
 * TradingView market data engine for US Equities & Cryptocurrencies (excludes China A-shares).
 * Uses TradingView Scanner HTTP API + Symbol Search API + WebSocket OHLCV bars with optional
 * TradingView subscriber credentials (sessionid / sessionid_sign / authToken).
 */

export type TradingViewMarket = 'us' | 'crypto'
export type TradingViewSession = 'regular' | 'extended'

export const TV_MAX_BARS = 10_000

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

export interface TradingViewAuthStatus {
  mode: 'public' | 'auth_token' | 'session_cookie'
  authenticated: boolean
  token: string
  plan?: string
  reason?: string
}

export const TV_SCANNER_AMERICA = 'https://scanner.tradingview.com/america/scan'
export const TV_SCANNER_CRYPTO = 'https://scanner.tradingview.com/crypto/scan'
export const TV_SCANNER_GLOBAL = 'https://scanner.tradingview.com/global/scan'
export const TV_SYMBOL_SEARCH = 'https://symbol-search.tradingview.com/symbol_search/v3/'
export const TV_WS_URL = 'wss://data.tradingview.com/socket.io/websocket?from=chart%2F&type=chart'
export const TV_PRO_WS_URL = 'wss://prodata.tradingview.com/socket.io/websocket?from=chart%2F&type=chart'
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

function extractPlanFromToken(token: string): string | undefined {
  const parts = token.split('.')
  if (parts.length < 2) return undefined
  try {
    const b64 = parts[1]!.replaceAll('-', '+').replaceAll('_', '/')
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
    if (typeof atob !== 'function') return undefined
    const raw = atob(padded)
    const payload = JSON.parse(raw) as Record<string, unknown>
    const plan = typeof payload.plan === 'string' ? payload.plan.trim() : ''
    return plan || undefined
  } catch {
    return undefined
  }
}

export async function verifyTradingViewAuth(
  auth: TradingViewAuthConfig = {},
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<TradingViewAuthStatus> {
  const direct = auth.authToken?.trim() || ''
  if (direct) {
    if (direct === 'unauthorized_user_token') {
      return { mode: 'auth_token', authenticated: false, token: direct, reason: 'TRADINGVIEW_AUTH_TOKEN 为公开匿名令牌' }
    }
    return { mode: 'auth_token', authenticated: true, token: direct, plan: extractPlanFromToken(direct) }
  }
  const sid = auth.sessionId?.trim() || ''
  const sign = auth.sessionIdSign?.trim() || ''
  if (!sid) {
    return { mode: 'public', authenticated: false, token: 'unauthorized_user_token' }
  }
  try {
    const cookie = sign ? `sessionid=${sid}; sessionid_sign=${sign}` : `sessionid=${sid}`
    const resp = await fetcher(`${TV_ORIGIN}/chart/`, {
      headers: { 'User-Agent': TV_UA, Cookie: cookie },
      signal: AbortSignal.timeout(15_000),
    })
    if (!resp.ok) {
      return { mode: 'session_cookie', authenticated: false, token: 'unauthorized_user_token', reason: `TradingView 页面返回 HTTP ${resp.status}` }
    }
    const html = await resp.text()
    const match = html.match(/"auth_token"\s*:\s*"([^"]+)"/)
    const token = match?.[1]?.trim() || ''
    if (!token) {
      return { mode: 'session_cookie', authenticated: false, token: 'unauthorized_user_token', reason: '响应中未找到 auth_token（可能被风控拦截或 Cookie 格式有误）' }
    }
    if (token === 'unauthorized_user_token') {
      return { mode: 'session_cookie', authenticated: false, token, reason: 'TradingView 返回匿名令牌，sessionid 已失效或 sessionid_sign 不匹配' }
    }
    cachedAuth = { key: `${sid}:${sign}`, token, expiresAt: Date.now() + 30 * 60_000 }
    return { mode: 'session_cookie', authenticated: true, token, plan: extractPlanFromToken(token) }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { mode: 'session_cookie', authenticated: false, token: 'unauthorized_user_token', reason: `换取 auth_token 失败: ${msg}` }
  }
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
  const status = await verifyTradingViewAuth(auth, fetcher)
  return status.token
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

export interface CompletedBarsResult<T extends { date: string }> {
  bars: T[]
  excludedDates: string[]
}

const BAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/

function cryptoBarCloseMs(dateStr: string, interval: string): number | null {
  const match = BAR_DATE_RE.exec(dateStr.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4] ?? 0)
  const minute = Number(match[5] ?? 0)
  const second = Number(match[6] ?? 0)
  const openMs = Date.UTC(year, month - 1, day, hour, minute, second)
  const openDate = new Date(openMs)
  if (openDate.getUTCFullYear() !== year || openDate.getUTCMonth() !== month - 1 || openDate.getUTCDate() !== day) {
    return null
  }
  const tvInterval = INTERVAL_MAP[String(interval || '1D').trim()] || '1D'
  if (tvInterval === '1M') return Date.UTC(year, month, 1)
  if (tvInterval === '1W') return openMs + 7 * 86_400_000
  if (tvInterval === '1D') return openMs + 86_400_000
  const minutes = Number(tvInterval)
  return Number.isFinite(minutes) && minutes > 0 ? openMs + minutes * 60_000 : null
}

/** Drop still-forming 24/7 crypto bars whose UTC close time is still in the future. */
export function dropIncompleteCryptoBars<T extends { date: string }>(
  symbol: string,
  rows: T[],
  interval = '1D',
  nowMs = Date.now(),
): CompletedBarsResult<T> {
  if (!symbol.trim() || isCnAshareSymbol(symbol) || detectTradingViewMarket(symbol) !== 'crypto' || rows.length === 0) {
    return { bars: rows, excludedDates: [] }
  }
  const bars: T[] = []
  const excludedDates: string[] = []
  for (const row of rows) {
    const closeMs = cryptoBarCloseMs(row.date, interval)
    if (closeMs !== null && nowMs < closeMs) {
      excludedDates.push(row.date)
      continue
    }
    bars.push(row)
  }
  if (bars.length === 0) return { bars: rows, excludedDates: [] }
  return { bars, excludedDates }
}

function resolveTvWsUrl(authToken: string): string {
  const plan = extractPlanFromToken(authToken)
  return plan && plan.toLowerCase() !== 'free' ? TV_PRO_WS_URL : TV_WS_URL
}

export async function fetchTradingViewBars(opts: {
  symbol: string
  interval?: string
  bars?: number
  adjust?: 'splits' | 'dividends'
  session?: TradingViewSession
  auth?: TradingViewAuthConfig
  timeoutMs?: number
  fetcher?: typeof globalThis.fetch
}): Promise<TradingViewBar[]> {
  const tvSymbol = await resolveExactTradingViewSymbol(opts.symbol, opts.fetcher)
  const tvInterval = INTERVAL_MAP[String(opts.interval || '1D').trim()] || '1D'
  const count = Math.max(10, Math.min(Number(opts.bars || 320), TV_MAX_BARS))
  const intraday = !['1D', '1W', '1M'].includes(tvInterval)
  const authToken = await resolveTradingViewAuthToken(opts.auth, opts.fetcher)
  const symPayload: Record<string, string> = { symbol: tvSymbol, adjustment: opts.adjust || 'splits' }
  if (opts.session === 'extended') symPayload.session = 'extended'
  const symSpec = JSON.stringify(symPayload)
  const timeoutMs = opts.timeoutMs ?? 15_000
  const primaryUrl = resolveTvWsUrl(authToken)
  try {
    return await fetchTvBarsFromUrl({ wsUrl: primaryUrl, tvSymbol, tvInterval, count, intraday, authToken, symSpec, timeoutMs })
  } catch (err) {
    if (primaryUrl !== TV_PRO_WS_URL && err instanceof Error && err.message === 'TV_REDIRECT_TO_PRO') {
      return fetchTvBarsFromUrl({ wsUrl: TV_PRO_WS_URL, tvSymbol, tvInterval, count, intraday, authToken, symSpec, timeoutMs })
    }
    throw err
  }
}

function fetchTvBarsFromUrl(params: {
  wsUrl: string
  tvSymbol: string
  tvInterval: string
  count: number
  intraday: boolean
  authToken: string
  symSpec: string
  timeoutMs: number
}): Promise<TradingViewBar[]> {
  const { wsUrl, tvSymbol, tvInterval, count, intraday, authToken, symSpec, timeoutMs } = params
  const sessionId = `cs_${Math.random().toString(36).slice(2, 14)}`

  return new Promise<TradingViewBar[]>((resolve, reject) => {
    const WsCtor = globalThis.WebSocket as unknown as new (url: string, opts?: unknown) => WebSocket
    if (!WsCtor) {
      reject(new Error('Runtime WebSocket is unavailable'))
      return
    }
    const ws = new WsCtor(wsUrl, { headers: { Origin: TV_ORIGIN, 'User-Agent': TV_UA } })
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
        if (pkt.m === 'redirect_to_pro') {
          finish(() => reject(new Error('TV_REDIRECT_TO_PRO')))
          return
        }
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

const GLOBAL_SCANNER_SYMBOLS = new Set([
  'TVC:DXY', 'TVC:US10Y', 'TVC:US02Y', 'TVC:GOLD', 'TVC:USOIL', 'TVC:UKOIL', 'SP:SPX',
  'CRYPTOCAP:BTC.D', 'CRYPTOCAP:ETH.D', 'CRYPTOCAP:USDT.D', 'CRYPTOCAP:OTHERS.D',
  'CRYPTOCAP:TOTAL', 'CRYPTOCAP:TOTAL2', 'CRYPTOCAP:TOTAL3', 'BINANCE:BTCUSDT.P',
])

function isGlobalScannerSymbol(symbol: string): boolean {
  return GLOBAL_SCANNER_SYMBOLS.has(symbol) || symbol.startsWith('CRYPTOCAP:') || symbol.endsWith('.P')
}

export async function fetchTradingViewQuotes(
  symbols: string[],
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<Record<string, TradingViewQuote>> {
  const usTickerSet = new Set<string>()
  const cryptoTickerSet = new Set<string>()
  const globalTickerSet = new Set<string>()
  const usAliases: Array<{ canonical: string; candidates: string[] }> = []
  for (const raw of symbols) {
    if (!raw.trim() || isCnAshareSymbol(raw)) continue
    const tvSym = normalizeTradingViewSymbol(raw)
    if (isGlobalScannerSymbol(tvSym)) {
      globalTickerSet.add(tvSym)
    } else if (detectTradingViewMarket(tvSym) === 'crypto') {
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
    [TV_SCANNER_GLOBAL, Array.from(globalTickerSet), 'us'],
  ]
  await Promise.all(jobs.map(async ([url, tickers, market]) => {
    if (tickers.length === 0) return
    const rows = await scannerPost(url, { symbols: { tickers }, columns: cols }, fetcher)
    for (const row of rows) {
      const sym = String(row.s || '')
      const d = row.d || []
      if (!sym || d.length < cols.length) continue
      const resolvedMarket: TradingViewMarket = detectTradingViewMarket(sym) === 'crypto' ? 'crypto' : market
      out[sym] = {
        symbol: sym,
        name: String(d[1] || d[0] || sym),
        market: resolvedMarket,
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

function epochSecToIsoDate(v: unknown): string | null {
  const n = numOrNull(v)
  if (n == null || n <= 0) return null
  const ms = n > 1e12 ? n : n * 1000
  return new Date(ms).toISOString().slice(0, 10)
}

function ratioPct(num: number | null, den: number | null): number | null {
  if (num == null || den == null || den <= 0) return null
  return Number(((num / den) * 100).toFixed(2))
}

export async function fetchTradingViewFundamentals(
  rawSymbol: string,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<Record<string, unknown> | null> {
  const tvSym = await resolveExactTradingViewSymbol(rawSymbol, fetcher)
  const market = detectTradingViewMarket(tvSym)
  if (market === 'crypto') {
    const cols = ['close', 'change', 'volume', '24h_vol|5', 'market_cap_calc', 'RSI', 'ADX', 'ATR', 'Volatility.D', 'Recommend.All', 'relative_volume_10d_calc']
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
      adx: numOrNull(d[6]),
      atr: numOrNull(d[7]),
      volatility_d: numOrNull(d[8]),
      recommend_all: numOrNull(d[9]),
      relative_volume_10d: numOrNull(d[10]),
    }
  }
  const cols = [
    'description', 'sector', 'industry', 'market_cap_basic', 'return_on_equity',
    'earnings_per_share_basic_ttm', 'book_value_per_share_fq', 'price_earnings_ttm', 'total_revenue_yoy_growth_ttm',
    'net_income_yoy_growth_ttm', 'gross_margin_ttm', 'net_margin_ttm',
    'debt_to_equity', 'free_cash_flow_margin_ttm',
    'total_liabilities_fq', 'total_assets_fq', 'cash_f_operating_activities_ttm', 'total_revenue_ttm',
    'fiscal_period_end_current', 'earnings_release_date', 'earnings_release_next_date', 'earnings_per_share_forecast_next_fq',
    'relative_volume_intraday|5', 'relative_volume_10d_calc', 'VWAP', 'RSI', 'ADX', 'ATR',
    'premarket_close', 'premarket_change', 'premarket_volume',
    'postmarket_close', 'postmarket_change', 'postmarket_volume',
    'Recommend.All', 'recommendation_mark', 'price_target_1y', 'price_target_median',
  ]
  const rows = await scannerPost(TV_SCANNER_AMERICA, { symbols: { tickers: [tvSym] }, columns: cols }, fetcher)
  const d = rows[0]?.d
  if (!d) return null
  const val = Object.fromEntries(cols.map((col, idx) => [col, d[idx]])) as Record<string, unknown>
  return {
    symbol: tvSym,
    market: 'us',
    name: String(val.description || tvSym),
    sector: String(val.sector || ''),
    industry: String(val.industry || ''),
    market_cap: numOrNull(val.market_cap_basic),
    roe: numOrNull(val.return_on_equity),
    eps_basic: numOrNull(val.earnings_per_share_basic_ttm),
    bps: numOrNull(val.book_value_per_share_fq),
    pe_ttm: numOrNull(val.price_earnings_ttm),
    revenue_yoy: numOrNull(val.total_revenue_yoy_growth_ttm),
    net_income_yoy: numOrNull(val.net_income_yoy_growth_ttm),
    gross_margin: numOrNull(val.gross_margin_ttm),
    net_margin: numOrNull(val.net_margin_ttm),
    debt_to_equity: numOrNull(val.debt_to_equity),
    free_cash_flow_margin_ttm: numOrNull(val.free_cash_flow_margin_ttm),
    debt_to_asset_ratio: ratioPct(numOrNull(val.total_liabilities_fq), numOrNull(val.total_assets_fq)),
    operating_cash_to_revenue: ratioPct(numOrNull(val.cash_f_operating_activities_ttm), numOrNull(val.total_revenue_ttm)),
    period_end: epochSecToIsoDate(val.fiscal_period_end_current),
    announce_date: epochSecToIsoDate(val.earnings_release_date),
    earnings_release_date: epochSecToIsoDate(val.earnings_release_date),
    earnings_release_next_date: epochSecToIsoDate(val.earnings_release_next_date),
    eps_forecast_next_fq: numOrNull(val.earnings_per_share_forecast_next_fq),
    relative_volume_intraday: numOrNull(val['relative_volume_intraday|5']),
    relative_volume_10d: numOrNull(val.relative_volume_10d_calc),
    vwap: numOrNull(val.VWAP),
    rsi: numOrNull(val.RSI),
    adx: numOrNull(val.ADX),
    atr: numOrNull(val.ATR),
    premarket_close: numOrNull(val.premarket_close),
    premarket_change: numOrNull(val.premarket_change),
    premarket_volume: numOrNull(val.premarket_volume),
    postmarket_close: numOrNull(val.postmarket_close),
    postmarket_change: numOrNull(val.postmarket_change),
    postmarket_volume: numOrNull(val.postmarket_volume),
    recommend_all: numOrNull(val['Recommend.All']),
    recommendation_mark: numOrNull(val.recommendation_mark),
    price_target_1y: numOrNull(val.price_target_1y),
    price_target_median: numOrNull(val.price_target_median),
  }
}

export interface TradingViewOverviewDerived {
  yield_spread_10y_2y_bps: number | null
  hyg_lqd_ratio: number | null
  btc_perp_basis_pct: number | null
}

export async function fetchTradingViewOverview(
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<{
  tradeDate: string
  source: 'tradingview'
  benchmarks: TradingViewQuote[]
  macro: TradingViewQuote[]
  cryptoStructure: TradingViewQuote[]
  derived: TradingViewOverviewDerived
}> {
  const coreSymbols = ['AMEX:SPY', 'NASDAQ:QQQ', 'AMEX:IWM', 'TVC:VIX', 'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'CRYPTOCAP:TOTAL']
  const macroSymbols = ['NYSE:TRIN', 'TVC:DXY', 'TVC:US10Y', 'TVC:US02Y', 'AMEX:HYG', 'AMEX:LQD', 'NASDAQ:TLT', 'AMEX:GLD', 'TVC:USOIL']
  const cryptoSymbols = ['BINANCE:BTCUSDT.P', 'CRYPTOCAP:TOTAL2', 'CRYPTOCAP:TOTAL3', 'CRYPTOCAP:BTC.D', 'CRYPTOCAP:ETH.D', 'CRYPTOCAP:USDT.D']
  const map = await fetchTradingViewQuotes([...coreSymbols, ...macroSymbols, ...cryptoSymbols], fetcher)
  const pick = (syms: string[]) => syms.map((sym) => map[sym]).filter((item): item is TradingViewQuote => Boolean(item))
  const us10y = map['TVC:US10Y']?.close ?? null
  const us02y = map['TVC:US02Y']?.close ?? null
  const hyg = map['AMEX:HYG']?.close ?? null
  const lqd = map['AMEX:LQD']?.close ?? null
  const btcSpot = map['BINANCE:BTCUSDT']?.close ?? null
  const btcPerp = map['BINANCE:BTCUSDT.P']?.close ?? null
  return {
    tradeDate: new Date().toISOString().slice(0, 10),
    source: 'tradingview',
    benchmarks: pick(coreSymbols),
    macro: pick(macroSymbols),
    cryptoStructure: pick(cryptoSymbols),
    derived: {
      yield_spread_10y_2y_bps: us10y != null && us02y != null ? Number(((us10y - us02y) * 100).toFixed(1)) : null,
      hyg_lqd_ratio: hyg != null && lqd != null && lqd > 0 ? Number((hyg / lqd).toFixed(4)) : null,
      btc_perp_basis_pct: btcPerp != null && btcSpot != null && btcSpot > 0 ? Number((((btcPerp - btcSpot) / btcSpot) * 100).toFixed(3)) : null,
    },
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
