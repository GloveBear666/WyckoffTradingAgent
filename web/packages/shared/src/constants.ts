export const PROVIDERS = [
  'gemini', 'muse', 'openai', 'deepseek', 'anthropic',
] as const

export type Provider = (typeof PROVIDERS)[number]

export const PROVIDER_LABELS: Record<Provider, string> = {
  gemini: 'Gemini (Google)',
  muse: 'Meta Muse (api.meta.ai)',
  openai: 'OpenAI / Compatible',
  deepseek: 'DeepSeek',
  anthropic: 'Anthropic / Compatible',
}

export const PROVIDER_BASE_URLS: Record<Provider, string> = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  muse: 'https://api.meta.ai/v1',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  anthropic: 'https://api.anthropic.com',
}

export const ALLOWED_MODEL_BASE_URLS = [
  PROVIDER_BASE_URLS.gemini,
  PROVIDER_BASE_URLS.muse,
  PROVIDER_BASE_URLS.openai,
  PROVIDER_BASE_URLS.deepseek,
  PROVIDER_BASE_URLS.anthropic,
] as const

export const ALLOWED_PROXY_TARGET_ORIGINS = [
  'https://generativelanguage.googleapis.com',
  'https://api.meta.ai',
  'https://api.openai.com',
  'https://api.deepseek.com',
  'https://api.anthropic.com',
  'https://scanner.tradingview.com',
  'https://symbol-search.tradingview.com',
] as const

const ALLOWED_MODEL_BASE_URL_SET = new Set(ALLOWED_MODEL_BASE_URLS.map(normalizeBaseUrl))
const ALLOWED_MODEL_ORIGINS = new Set([
  'https://generativelanguage.googleapis.com',
  'https://api.meta.ai',
  'https://api.openai.com',
  'https://api.deepseek.com',
  'https://api.anthropic.com',
])

function parseExtraOrigins(raw?: string): Set<string> {
  const out = new Set<string>()
  for (const item of String(raw || '').split(',')) {
    const trimmed = item.trim()
    if (!trimmed) continue
    try {
      out.add(new URL(trimmed).origin)
    } catch {
      // Ignore malformed origins.
    }
  }
  return out
}

export function isAllowedModelBaseUrl(raw: string, extraAllowedOrigins?: string): boolean {
  try {
    const url = new URL(raw)
    if (ALLOWED_MODEL_BASE_URL_SET.has(normalizeBaseUrl(url.href)) || ALLOWED_MODEL_ORIGINS.has(url.origin)) {
      return true
    }
    return parseExtraOrigins(extraAllowedOrigins).has(url.origin)
  } catch {
    return false
  }
}

export function isSafeProviderBaseUrl(raw: string, extraAllowedOrigins?: string): boolean {
  try {
    const url = new URL(raw)
    if (url.username || url.password) return false
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    // Always block link-local cloud metadata endpoints (AWS/GCP/Azure IMDS), including IPv4-mapped IPv6.
    if (
      /^169\.254\./.test(host)
      || /^::ffff:(?:169\.254\.|a9fe:)/.test(host)
      || host.startsWith('fe8')
      || host.startsWith('fe9')
      || host.startsWith('fea')
      || host.startsWith('feb')
    ) {
      return false
    }
    const explicitlyAllowed = parseExtraOrigins(extraAllowedOrigins).has(url.origin)
    if (explicitlyAllowed) {
      return ['https:', 'http:'].includes(url.protocol) && Boolean(host)
    }
    if (url.protocol !== 'https:' || (url.port && url.port !== '443')) return false
    if (
      host === 'localhost'
      || host.endsWith('.localhost')
      || host === '::1'
      || host === '::'
      || host === '0:0:0:0:0:0:0:0'
      || host === '0:0:0:0:0:0:0:1'
      || host.startsWith('::ffff:')
    ) return false
    if (/^(10\.|127\.|192\.168\.)/.test(host)) return false
    const match = host.match(/^172\.(\d{1,3})\./)
    if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return false
    if (/^(0\.|224\.|240\.)/.test(host) || host.startsWith('fc') || host.startsWith('fd')) return false
    return Boolean(host)
  } catch {
    return false
  }
}

function normalizeBaseUrl(raw: string): string {
  return raw.replace(/\/+$/, '')
}

export const PROVIDER_DEFAULT_MODELS: Record<Provider, string> = {
  gemini: 'gemini-2.5-flash',
  muse: 'muse-spark-1.3',
  openai: 'gpt-4o',
  deepseek: 'deepseek-v4-flash',
  anthropic: 'claude-sonnet-4-20250514',
}

export const PROVIDER_PRESET_MODELS: Record<Provider, readonly string[]> = {
  gemini: [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.1-pro-preview',
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite',
  ],
  muse: [
    'muse-spark-1.3',
    'muse-wonder-1.0',
    'muse-ember-1.1',
  ],
  openai: [
    'gpt-4.1',
    'gpt-4.1-mini',
    'gpt-4o',
    'o4-mini',
    'o3',
  ],
  deepseek: [
    'deepseek-v4-flash',
    'deepseek-v4-pro',
    'deepseek-chat',
    'deepseek-reasoner',
  ],
  anthropic: [
    'claude-sonnet-4-5',
    'claude-opus-4-1',
    'claude-sonnet-4-20250514',
    'claude-3-5-haiku-latest',
  ],
}

export const REASONING_EFFORTS = ['low', 'medium', 'high', 'max'] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

export const TOOL_REASONING_EFFORTS = ['inherit', 'low', 'medium', 'high', 'max'] as const
export type ToolReasoningEffort = (typeof TOOL_REASONING_EFFORTS)[number]

export function resolveToolReasoningEffort(
  toolEffort: string | undefined,
  mainEffort: ReasoningEffort = 'high',
): ReasoningEffort {
  const raw = String(toolEffort || '').trim().toLowerCase()
  if ((REASONING_EFFORTS as readonly string[]).includes(raw)) return raw as ReasoningEffort
  return mainEffort
}

export const GEMINI_OFFICIAL_ORIGIN = 'https://generativelanguage.googleapis.com'
export const GEMINI_CONTEXT_WINDOW = 1_048_576
export const GEMINI_REPORT_MAX_OUTPUT_TOKENS = 32_768
export const GEMINI_AGENT_MAX_OUTPUT_TOKENS = 65_536

export function isGeminiThinkingModel(model: string): boolean {
  const id = String(model || '').trim().toLowerCase()
  return /^gemini-(?:2\.5|3|4|thinking)/.test(id)
}

export function isOfficialGemini(provider: string, model: string, baseUrl: string): boolean {
  if (provider !== 'gemini') return false
  try {
    return new URL(baseUrl).origin === GEMINI_OFFICIAL_ORIGIN && isGeminiThinkingModel(model)
  } catch {
    return false
  }
}

export function geminiThinkingBody(level: string | undefined, model = ''): Record<string, unknown> {
  if (!isGeminiThinkingModel(model)) return {}
  const raw = String(level || 'high').trim().toLowerCase()
  if (raw === 'off' || raw === 'none') return { reasoning_effort: 'none' }
  if (raw === 'minimal' || raw === 'low') return { reasoning_effort: 'low' }
  if (raw === 'medium') return { reasoning_effort: 'medium' }
  return { reasoning_effort: 'high' }
}

export const TABLE_NAMES = {
  USER_SETTINGS: 'user_settings',
  PORTFOLIOS: 'portfolios',
  PORTFOLIO_POSITIONS: 'portfolio_positions',
  TRADE_ORDERS: 'trade_orders',
  RECOMMENDATION_TRACKING: 'recommendation_tracking',
} as const
