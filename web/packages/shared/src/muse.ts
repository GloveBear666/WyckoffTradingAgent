export const MUSE_OFFICIAL_ORIGIN = 'https://api.meta.ai'
export const MUSE_OFFICIAL_BASE_URL = `${MUSE_OFFICIAL_ORIGIN}/v1`
export const MUSE_CONTEXT_WINDOW = 1_048_576
export const MUSE_AGENT_MAX_OUTPUT_TOKENS = 65_536
export const MUSE_REPORT_MAX_OUTPUT_TOKENS = 32_768
export const MUSE_DEFAULT_MODEL = 'muse-spark-1.3'
export const MUSE_MODELS = ['muse-spark-1.3', 'muse-wonder-1.0', 'muse-ember-1.1'] as const

export const MUSE_REASONING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type MuseReasoningLevel = (typeof MUSE_REASONING_LEVELS)[number]

export function isMuseModel(model: string): boolean {
  const id = String(model || '').trim().toLowerCase()
  return id.startsWith('muse-spark') || id.startsWith('muse-wonder') || id.startsWith('muse-ember') || id.startsWith('muse-')
}

export function isOfficialMuseBaseUrl(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).origin === MUSE_OFFICIAL_ORIGIN
  } catch {
    return false
  }
}

export function isOfficialMuse(provider: string, model: string, baseUrl: string): boolean {
  return provider === 'muse' && isOfficialMuseBaseUrl(baseUrl) && isMuseModel(model)
}

export function defaultMuseReasoningLevel(model: string): MuseReasoningLevel {
  const id = String(model || '').trim().toLowerCase()
  return id.startsWith('muse-wonder') || id.startsWith('muse-ember') ? 'max' : 'xhigh'
}

export function normalizeMuseReasoningLevel(level: string | undefined, model = ''): MuseReasoningLevel {
  const raw = String(level || '').trim().toLowerCase()
  if (raw === 'off') return 'minimal'
  if ((MUSE_REASONING_LEVELS as readonly string[]).includes(raw)) return raw as MuseReasoningLevel
  return defaultMuseReasoningLevel(model)
}

export function museChatThinkingBody(level: string | undefined, model = ''): Record<string, unknown> {
  return { reasoning_effort: normalizeMuseReasoningLevel(level, model) }
}

export function museResponsesReasoningBody(level: string | undefined, model = ''): Record<string, unknown> {
  return { reasoning: { effort: normalizeMuseReasoningLevel(level, model) } }
}
