import { useCallback, useEffect, useMemo, useState } from 'react'
import { isCnAshareSymbol, isSupportedKlineCode, marketWatchSymbol, normalizeTradingViewSymbol } from '@wyckoff/shared'
import { matchesSelectedQuery } from '@/components/stock-search-box'
import { resolveStockQuery, type StockSearchResult } from '@/lib/market-search'
import { isFiniteNumber } from '@/lib/format'
import type { MarketWatchQuote, MarketWatchSnapshot, PinStockInput, WatchItem } from './types'
import { asRecord, normalizeStockCode, nullableNumber, sanitizeText } from './utils'

export const WATCHLIST_LIMIT = 18
const WATCHLIST_STORAGE_VERSION = 'reading-room-watchlist-v1'

export type ManualWatchResolution =
  | { ok: true; code: string; name: string }
  | { ok: false; error: string }

export async function resolveManualWatchTarget(
  rawInput: string,
  selectedStock: StockSearchResult | null,
  lookup: (query: string) => Promise<StockSearchResult | null> = resolveStockQuery,
): Promise<ManualWatchResolution> {
  const query = rawInput.trim()
  if (!query) return { ok: false, error: '请输入美股或加密货币代码' }
  if (selectedStock && matchesSelectedQuery(query, selectedStock, 'analysis')) {
    return { ok: true, code: selectedStock.analysisCode, name: selectedStock.name }
  }
  if (isCnAshareSymbol(query)) {
    return { ok: false, error: '当前仅支持美股与加密货币，不支持 A 股或港股代码' }
  }
  if (query.includes(':') && isSupportedKlineCode(query)) {
    return { ok: true, code: normalizeTradingViewSymbol(query), name: '' }
  }
  const matched = await lookup(query).catch(() => null)
  if (matched) return { ok: true, code: matched.analysisCode, name: matched.name }
  if (isSupportedKlineCode(query)) return { ok: true, code: normalizeTradingViewSymbol(query), name: '' }
  return { ok: false, error: '未找到支持的美股或加密货币标的，请从下拉建议选择或输入有效代码（如 AAPL、BTCUSDT）' }
}

export function upsertWatchItem(current: WatchItem[], item: PinStockInput, now = new Date().toISOString()): WatchItem[] {
  const code = normalizeStockCode(item.code)
  if (!code) return current
  const targetSymbol = marketWatchSymbol(code)
  const matches = (entry: WatchItem) => entry.code === code || marketWatchSymbol(entry.code) === targetSymbol
  const existing = current.find(matches)
  const nextItem: WatchItem = {
    id: `watch-${code}`,
    code,
    name: sanitizeText(item.name) || existing?.name || '',
    reason: sanitizeText(item.reason) || existing?.reason || '读盘室观察',
    source: sanitizeText(item.source) || existing?.source || '读盘室',
    trigger: sanitizeText(item.trigger) || existing?.trigger || '等放量突破或回踩确认',
    invalidation: sanitizeText(item.invalidation) || existing?.invalidation || '跌破关键支撑或证据消失',
    addedAt: existing?.addedAt || now,
    updatedAt: now,
    score: item.score ?? existing?.score ?? null,
    changePct: item.changePct ?? existing?.changePct ?? null,
    phase: sanitizeText(item.phase) || existing?.phase || null,
    action: sanitizeText(item.action) || existing?.action || null,
  }
  return [nextItem, ...current.filter((entry) => !matches(entry))].slice(0, WATCHLIST_LIMIT)
}

export interface ReadingRoomWatchlist {
  items: WatchItem[]
  add: (item: PinStockInput) => void
  remove: (code: string) => void
}

export function useReadingRoomWatchlist(userId: string | undefined): ReadingRoomWatchlist {
  const storageKey = useMemo(() => watchlistStorageKey(userId), [userId])
  const [items, setItems] = useState<WatchItem[]>([])
  const [loadedKey, setLoadedKey] = useState('')

  useEffect(() => {
    setItems(readWatchlist(storageKey))
    setLoadedKey(storageKey)
  }, [storageKey])

  useEffect(() => {
    if (loadedKey !== storageKey) return
    writeWatchlist(storageKey, items)
  }, [items, loadedKey, storageKey])

  const add = useCallback((item: PinStockInput) => {
    setItems((current) => upsertWatchItem(current, item))
  }, [])

  const remove = useCallback((code: string) => {
    const normalized = normalizeStockCode(code)
    setItems((current) => current.filter((item) => item.code !== normalized))
  }, [])

  return useMemo(() => ({ items, add, remove }), [add, items, remove])
}

function watchlistStorageKey(userId: string | undefined): string {
  return `wyckoff:${userId || 'guest'}:${WATCHLIST_STORAGE_VERSION}`
}

function readWatchlist(key: string): WatchItem[] {
  if (typeof window === 'undefined') return []
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) || '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.map(normalizeWatchItem).filter(Boolean).slice(0, WATCHLIST_LIMIT) as WatchItem[]
  } catch {
    return []
  }
}

function writeWatchlist(key: string, items: WatchItem[]) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, JSON.stringify(items.slice(0, WATCHLIST_LIMIT)))
  } catch {
    // localStorage may be disabled; the in-memory basket still works for this session.
  }
}

function normalizeWatchItem(value: unknown): WatchItem | null {
  const item = asRecord(value)
  const code = normalizeStockCode(item?.code)
  if (!item || !code) return null
  return {
    id: sanitizeText(item.id) || `watch-${code}`,
    code,
    name: sanitizeText(item.name),
    reason: sanitizeText(item.reason) || '读盘室观察',
    source: sanitizeText(item.source) || '读盘室',
    trigger: sanitizeText(item.trigger) || '等放量突破或回踩确认',
    invalidation: sanitizeText(item.invalidation) || '跌破关键支撑或证据消失',
    addedAt: sanitizeText(item.addedAt) || new Date().toISOString(),
    updatedAt: sanitizeText(item.updatedAt) || new Date().toISOString(),
    score: nullableNumber(item.score),
    changePct: nullableNumber(item.changePct),
    phase: sanitizeText(item.phase) || null,
    action: sanitizeText(item.action) || null,
  }
}

export function findWatchQuote(code: string, snapshot: MarketWatchSnapshot | null): MarketWatchQuote | null {
  if (!snapshot) return null
  const normalized = normalizeStockCode(code)
  const targetSymbol = marketWatchSymbol(normalized)
  return snapshot.quotes.find((quote) => normalizeStockCode(quote.requestedCode) === normalized)
    || snapshot.quotes.find((quote) => normalizeStockCode(quote.symbol) === targetSymbol)
    || null
}

export function formatWatchPrice(price: number | null | undefined, code: string): string {
  if (!isFiniteNumber(price)) return '暂无报价'
  const prefix = /^\d{6}(?:\.(?:SH|SZ|BJ))?$/.test(code) ? '¥' : ''
  const abs = Math.abs(price)
  if (abs === 0) return `${prefix}0.00`
  if (abs < 0.01) return `${prefix}${price.toFixed(8).replace(/0+$/, '').replace(/\.$/, '')}`
  if (abs < 1) return `${prefix}${price.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
  return `${prefix}${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function formatWatchVolume(volume: number | null | undefined): string {
  if (!isFiniteNumber(volume)) return '--'
  return volume.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

export function formatWatchTimestamp(value: string | null | undefined, fallback = '时间未知'): string {
  if (!value) return fallback
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export interface WatchlistQuoteSummary {
  readyCount: number
  upCount: number
  downCount: number
  flatCount: number
  basis: 'live' | 'snapshot' | 'none'
}

export function summarizeWatchlistQuotes(items: WatchItem[], snapshot: MarketWatchSnapshot | null): WatchlistQuoteSummary {
  const readyCount = snapshot
    ? snapshot.quotes.filter((quote) => isFiniteNumber(quote.price) || isFiniteNumber(quote.changePct)).length
    : 0
  const hasLiveChanges = Boolean(snapshot?.state === 'ready' && items.some((item) => isFiniteNumber(findWatchQuote(item.code, snapshot)?.changePct)))
  const hasSnapshotChanges = items.some((item) => isFiniteNumber(item.changePct))
  const basis: WatchlistQuoteSummary['basis'] = hasLiveChanges ? 'live' : hasSnapshotChanges ? 'snapshot' : 'none'
  let upCount = 0
  let downCount = 0
  let flatCount = 0
  for (const item of items) {
    const value = basis === 'live' ? findWatchQuote(item.code, snapshot)?.changePct : basis === 'snapshot' ? item.changePct : null
    if (!isFiniteNumber(value)) continue
    if (value > 0) upCount += 1
    else if (value < 0) downCount += 1
    else flatCount += 1
  }
  return { readyCount, upCount, downCount, flatCount, basis }
}
