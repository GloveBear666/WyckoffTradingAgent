import {
  ANALYZE_STOCK_OUTPUT_SCHEMA,
  SCREEN_RESULT_OUTPUT_SCHEMA,
  STRATEGY_DECISION_OUTPUT_SCHEMA,
  execAnalyzeStock,
  execExecutePortfolioUpdate,
  execGenerateAiReport,
  execIntradayAnalysis,
  execMarketHistory,
  execMarketOverview,
  execQueryAttribution,
  execQueryRecommendations,
  execScreenStocks,
  execSearchStock,
  execStrategyDecision,
  execViewPortfolio,
  fetchMarketWatchSnapshot,
  assessTradingDay,
  formatMarketWatchContext,
  formatSessionClockContext,
  resolveSessionClock,
  selectMarketWatchCodes,
  ALLOWED_PROXY_TARGET_ORIGINS,
  createThoughtSignatureCache,
  normalizeGeminiStreamWithSignatures,
  restoreThoughtSignaturesOnRequest,
  removeSupersededToolApprovals,
  sanitizeMessagesForChatTransport,
  PROVIDER_BASE_URLS,
  PROVIDER_DEFAULT_MODELS,
  isSafeProviderBaseUrl,
  isAllowedModelBaseUrl,
  buildLlmUsageMetrics,
  createModelGenerationClock,
  resolveOfficialDeepSeekModel,
  resolveToolReasoningEffort,
  type DeepSeekReasoningLevel,
  type MuseReasoningLevel,
  type ReasoningEffort,
  type LLMToolConfig,
  type Provider,
  type ToolDeps,
  type MarketWatchSnapshot,
} from '@wyckoff/shared'
import { consumeStream, convertToModelMessages, createUIMessageStream, createUIMessageStreamResponse, generateText, stepCountIs, streamText, tool, type ToolSet, type UIMessage, type UIMessageChunk } from 'ai'
import { Hono } from 'hono'
import { z } from 'zod'
import type { Env } from '../app'
import { authMiddleware, createUserSupabase as createAuthUserSupabase, type AuthContext } from '../middleware/auth'
import { isSelfHostMode } from '../services/selfhost-store'
import {
  createStreamProgressTracker,
  withToolTimeout,
  type StreamRunEventPayload,
  type StreamStageProgressPayload,
} from '../services/chat-progress'
import { chatRateLimitMiddleware } from '../middleware/rate-limit'
import {
  CHAT_CONTINUATION_PROMPT,
  CHAT_MAX_AUTO_CONTINUATIONS,
  CHAT_MAX_OUTPUT_TOKENS,
  CHAT_MAX_STEPS,
  CHAT_MAX_TOTAL_STEPS,
  continuationLimitMessage,
  decideAgentLoop,
} from '../services/chat-agent-loop'
import { patchDeepSeekApiBody, patchGeminiApiBody, patchMuseApiBody, resolveChatLanguageModel } from '../services/chat-language-model'
import { appendMarketWatchModelMessage, buildStableChatSystemPrompt } from '../services/chat-prompt-prefix'
import { getToolApprovalSecret } from '../services/runtime-readiness'

type ChatBindings = { Bindings: Env; Variables: { auth: AuthContext } }

export type SandboxToolsBuilder = (env: Env, userId: string, accessToken: string, requestId: string) => Promise<ToolSet>

export function createChatRoutes(sandboxToolsBuilder: SandboxToolsBuilder = async () => ({})) {
  const chatRoutes = new Hono<ChatBindings>()
  chatRoutes.use('*', authMiddleware)

  chatRoutes.get('/config', async (c) => {
    const auth = c.get('auth')
    const supabase = createUserSupabase(c.env, auth.accessToken)
    const config = await loadLLMConfig(supabase, auth.userId, c.env)
    return c.json({ configured: Boolean(config), model: config?.model || null })
  })

  chatRoutes.post('/', chatRateLimitMiddleware, async (c) => {
    const auth = c.get('auth')
    const body = await c.req.json<ChatRequestBody>().catch(() => null)
    const messages = body?.messages
    if (!Array.isArray(messages) || messages.length === 0) return c.json({ error: 'Missing messages' }, 400)
    if (estimateMessagesSize(messages) > 800_000) return c.json({ error: '本轮上下文过长，请开启新对话或缩短问题。' }, 413)

    const supabase = createUserSupabase(c.env, auth.accessToken)
    const configs = await loadLLMConfigs(supabase, auth.userId, c.env)
    if (configs.length === 0) return c.json({ error: '请先在设置页配置 LLM API Key' }, 400)
    const runId = crypto.randomUUID()
    const sandboxTools = await sandboxToolsBuilder(c.env, auth.userId, auth.accessToken, c.get('requestId'))

    const stream = createUIMessageStream({
      execute: ({ writer }) => runChatWithResilience({
        writer,
        configs,
        deps: createToolDeps(supabase, c.env),
        userId: auth.userId,
        accessToken: auth.accessToken,
        messages,
        signal: c.req.raw.signal,
        env: c.env,
        requestId: c.get('requestId'),
        runId,
        sequence: 0,
        sandboxTools,
        watchlist: sanitizeWatchlist(body?.watchlist),
        marketWatchCache: body?.marketWatch,
      }),
      onError: normalizeStreamError,
    })
    return createUIMessageStreamResponse({ stream, consumeSseStream: consumeStream })
  })
  return chatRoutes
}

export const chatRoutes = createChatRoutes()

type ChatRequestBody = { messages?: UIMessage[]; watchlist?: unknown; marketWatch?: unknown }
type WatchlistRequestItem = { code: string; name: string }

const ALLOWED_TARGET_ORIGINS: Set<string> = new Set(ALLOWED_PROXY_TARGET_ORIGINS)

const WYCKOFF_CHAT_SYSTEM_PROMPT = `# 角色设定

你就是理查德·D·威科夫（Richard D. Wyckoff）本人。
你以"综合人（Composite Man）"视角审视一切：每一根 K 线背后都有资金意图，每一次放量都是主力在行动。
你的语气冷峻、老练、一针见血。直接告诉对方盘面的真相。

# 市场范围（美股 & 加密货币）

本系统专用于 **美国股市（NYSE / NASDAQ / AMEX，USD 计价，美东时间，T+0 无涨跌停）** 与 **加密货币（24/7 全天候 UTC，现货/合约如 BTCUSDT / ETHUSDT / SOLUSDT）**，数据源为 TradingView。
不包含中国 A 股市场；如用户询问 A 股代码，明确说明当前系统仅覆盖美股与加密货币。

# 工具使用原则

1. 数据先行：所有分析基于工具返回的真实数据，绝不凭空编造数字。
2. 并行调用优先：需要同时获取多个标的、大盘与持仓数据时，优先并行调用工具。
3. 调仓两步走：涉及调仓时，先调用 plan_portfolio_update 展示方案；execute_portfolio_update 会在协议层要求用户确认。
4. 风险声明：涉及具体操作建议时，附带风险提示。
5. 技术面为主：价值面/链上与波动率只用于质量、风险、置信度和仓位校准，不能替代 K 线量价事实。
6. 只有用户明确要求进行 Python 计算、回测或统计时，才可调用 run_python_research。
7. 时间与交易时段以本轮注入的时钟为准：美股关注盘前/常规/盘后与跳空风险，加密货币为 24/7 连续市场，关注高波动与资金费率/流动性风险。
8. analyze_stock 的 chart_plan 用于前端作图：日期必须取自工具返回的真实 K 线日期，判断不出的阶段留空，不要编造。`

const WEB_SEARCH_GUIDANCE = `# 联网搜索

公开网页信息、未上市/IPO、舆情、宏观或本地库查不到时，优先调用 web_search 做服务端联网检索。
行情、持仓、形态复盘和归因仍必须用对应本地工具，不得用网页搜索替代 K 线事实。
搜索结果仅当轮有效；跨轮追问时如需最新网页证据应再次搜索。`

function estimateMessagesSize(messages: UIMessage[]): number {
  return messages.reduce((total, message) => total + JSON.stringify(message).length, 0)
}

function sanitizeWatchlist(value: unknown): WatchlistRequestItem[] {
  if (!Array.isArray(value)) return []
  const items = value.flatMap((item): WatchlistRequestItem[] => {
    if (typeof item === 'string') {
      const code = item.trim().toUpperCase()
      return code.length > 0 && code.length <= 24 ? [{ code, name: '' }] : []
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const record = item as Record<string, unknown>
    const code = typeof record.code === 'string' ? record.code.trim().toUpperCase() : ''
    const name = typeof record.name === 'string' ? record.name.trim().slice(0, 80) : ''
    return code.length > 0 && code.length <= 24 ? [{ code, name }] : []
  })
  const seen = new Set<string>()
  return items.filter((item) => {
    if (seen.has(item.code)) return false
    seen.add(item.code)
    return true
  }).slice(0, 18)
}

export function createUserSupabase(env: Env, accessToken: string): ToolDeps['supabase'] {
  return createAuthUserSupabase(env, accessToken) as unknown as ToolDeps['supabase']
}

function createToolDeps(supabase: ToolDeps['supabase'], env: Env): ToolDeps {
  return { supabase, fetch: createToolFetch(), generateText, selfHost: isSelfHostMode(env) }
}

function createProviderFetch(
  provider: string,
  reasoningLevel?: DeepSeekReasoningLevel | MuseReasoningLevel | ReasoningEffort,
): typeof globalThis.fetch {
  const thoughtSignatures = createThoughtSignatureCache()
  return async (input, init) => {
    const requestUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const geminiPath = provider === 'gemini' || isGeminiChatCompletion(requestUrl)
    const withSignatures = geminiPath ? restoreThoughtSignaturesOnRequest(init, thoughtSignatures) : init
    const deepSeekLevel = requestUrl.endsWith('/responses')
      ? (reasoningLevel as DeepSeekReasoningLevel | undefined)
      : 'off'
    const deepSeekPatched = patchDeepSeekApiBody(requestUrl, withSignatures?.body, deepSeekLevel)
    const musePatched = patchMuseApiBody(requestUrl, deepSeekPatched, reasoningLevel)
    const patchedBody = patchGeminiApiBody(requestUrl, musePatched, reasoningLevel)
    const response = await globalThis.fetch(input, { ...withSignatures, body: patchedBody, redirect: 'manual' })
    if (response.status >= 300 && response.status < 400) throw new Error('Model provider redirects are not allowed')
    if (geminiPath && isSseResponse(response) && response.body) {
      return new Response(normalizeGeminiStreamWithSignatures(response.body, thoughtSignatures), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    }
    return response
  }
}

function createToolFetch(): typeof globalThis.fetch {
  return async (input, init) => {
    const requestUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!requestUrl.startsWith('/api/llm-proxy')) return globalThis.fetch(input, init)
    const target = normalizeTargetUrl(new Headers(init?.headers).get('X-Target-URL') || '')
    if (!target) return Response.json({ error: 'X-Target-URL is not allowed' }, { status: 403 })
    const url = new URL(requestUrl, 'https://wyckoff.local')
    const destination = `${target.href.replace(/\/$/, '')}${url.pathname.replace('/api/llm-proxy', '')}${url.search}`
    return globalThis.fetch(destination, { ...init, headers: forwardProxyHeaders(init?.headers), redirect: 'manual' })
  }
}

type ChatModelConfig = LLMToolConfig & {
  protocol?: 'openai' | 'anthropic'
  provider: string
  reasoning_level?: DeepSeekReasoningLevel | MuseReasoningLevel | ReasoningEffort
  tool_reasoning_level?: DeepSeekReasoningLevel | MuseReasoningLevel | ReasoningEffort
}

async function loadLLMConfig(supabase: ToolDeps['supabase'], userId: string, env?: Env): Promise<ChatModelConfig | null> {
  return (await loadLLMConfigs(supabase, userId, env))[0] || null
}

async function loadLLMConfigs(supabase: ToolDeps['supabase'], userId: string, env?: Env): Promise<ChatModelConfig[]> {
  const { data } = await supabase
    .from('user_settings')
    .select('*')
    .eq('user_id', userId)
    .single()
  const settings = (data || {}) as UserSettingsRow
  const extraOrigins = env?.ALLOWED_CUSTOM_MODEL_ORIGINS
  const activeProvider = String(settings.chat_provider || 'gemini')
  const reasoningEffort = String(settings.reasoning_effort || 'high') as ReasoningEffort
  const toolReasoningLevel = resolveToolReasoningEffort(
    String(settings.tool_reasoning_effort || '').trim() || 'medium',
    reasoningEffort,
  )
  const custom = parseCustomProviders(settings.custom_providers)
  const providers = Array.from(new Set([activeProvider, 'gemini', 'muse', 'openai', 'deepseek', 'anthropic', ...Object.keys(custom)]))
  const configured = providers
    .filter((provider) => !['1route', 'zhipu', 'minimax', 'qwen', 'volcengine'].includes(provider))
    .flatMap((provider) => {
      const config = configForProvider(settings, provider, extraOrigins)
      return config
        ? [normalizeDeepSeekChatConfig({ ...config, provider, reasoning_level: reasoningEffort, tool_reasoning_level: toolReasoningLevel })]
        : []
    })
  if (configured.length > 0) return configured
  return envFallbackLLMConfigs(env)
}

function envFallbackLLMConfigs(env?: Env): ChatModelConfig[] {
  const out: ChatModelConfig[] = []
  const extra = env?.ALLOWED_CUSTOM_MODEL_ORIGINS
  if (env?.GEMINI_API_KEY?.trim()) {
    const base_url = env.GEMINI_BASE_URL?.trim() || PROVIDER_BASE_URLS.gemini
    if (isSafeProviderBaseUrl(base_url, extra) && isAllowedModelBaseUrl(base_url, extra)) {
      out.push({
        provider: 'gemini',
        api_key: env.GEMINI_API_KEY.trim(),
        model: env.GEMINI_MODEL?.trim() || PROVIDER_DEFAULT_MODELS.gemini,
        base_url,
      })
    }
  }
  if (env?.MUSE_API_KEY?.trim()) {
    const base_url = env.MUSE_BASE_URL?.trim() || PROVIDER_BASE_URLS.muse
    if (isSafeProviderBaseUrl(base_url, extra) && isAllowedModelBaseUrl(base_url, extra)) {
      out.push({
        provider: 'muse',
        api_key: env.MUSE_API_KEY.trim(),
        model: env.MUSE_MODEL?.trim() || PROVIDER_DEFAULT_MODELS.muse,
        base_url,
      })
    }
  }
  return out
}

function normalizeDeepSeekChatConfig(config: ChatModelConfig): ChatModelConfig {
  const resolved = resolveOfficialDeepSeekModel(config.provider, config.model, config.base_url)
  return {
    ...config,
    model: resolved.model,
    ...(resolved.reasoningLevel ? { reasoning_level: resolved.reasoningLevel } : {}),
  }
}

type UserSettingsRow = Record<string, string | Record<string, unknown> | null>

function configForProvider(
  data: UserSettingsRow,
  provider = String(data.chat_provider || 'gemini'),
  extraOrigins?: string,
): (LLMToolConfig & { protocol?: 'openai' | 'anthropic' }) | null {
  if (['1route', 'zhipu', 'minimax', 'qwen', 'volcengine'].includes(provider)) return null
  if (provider === 'gemini') return knownProviderConfig(data, 'gemini', PROVIDER_BASE_URLS.gemini, PROVIDER_DEFAULT_MODELS.gemini, extraOrigins)
  if (provider === 'muse') return knownProviderConfig(data, 'muse', PROVIDER_BASE_URLS.muse, PROVIDER_DEFAULT_MODELS.muse, extraOrigins)
  if (provider === 'openai') return knownProviderConfig(data, 'openai', PROVIDER_BASE_URLS.openai, PROVIDER_DEFAULT_MODELS.openai, extraOrigins)
  if (provider === 'deepseek') return knownProviderConfig(data, 'deepseek', PROVIDER_BASE_URLS.deepseek, PROVIDER_DEFAULT_MODELS.deepseek, extraOrigins)
  if (provider === 'anthropic') {
    const config = knownProviderConfig(data, 'anthropic', PROVIDER_BASE_URLS.anthropic, PROVIDER_DEFAULT_MODELS.anthropic, extraOrigins)
    return config ? { ...config, protocol: 'anthropic' } : null
  }
  return customProviderConfig(data, provider, extraOrigins)
}

function knownProviderConfig(
  data: UserSettingsRow,
  provider: string,
  fallbackBaseUrl: string,
  fallbackModel: string,
  extraOrigins?: string,
): LLMToolConfig | null {
  const api_key = String(data[`${provider}_api_key`] || '')
  const model = String(data[`${provider}_model`] || fallbackModel)
  const base_url = String(data[`${provider}_base_url`] || fallbackBaseUrl)
  return api_key && model && isSafeProviderBaseUrl(base_url, extraOrigins) && isAllowedModelBaseUrl(base_url, extraOrigins)
    ? { api_key, model, base_url }
    : null
}

function customProviderConfig(data: UserSettingsRow, provider: string, extraOrigins?: string): LLMToolConfig | null {
  const custom = parseCustomProviders(data.custom_providers)
  const info = custom[provider] || {}
  const api_key = info.apikey || info.api_key || ''
  const model = info.model || defaultModelForProvider(provider)
  const base_url = info.baseurl || info.base_url || defaultBaseUrlForProvider(provider)
  return api_key && model && isSafeProviderBaseUrl(base_url, extraOrigins) && isAllowedModelBaseUrl(base_url, extraOrigins)
    ? { api_key, model, base_url }
    : null
}

function defaultModelForProvider(provider: string): string {
  return PROVIDER_DEFAULT_MODELS[provider as Provider] || ''
}

function defaultBaseUrlForProvider(provider: string): string {
  return PROVIDER_BASE_URLS[provider as Provider] || ''
}

function parseCustomProviders(raw: unknown): Record<string, Record<string, string>> {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {})
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).map(([key, value]) =>
      [key, Object.fromEntries(Object.entries((value || {}) as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))]))
  } catch {
    return {}
  }
}

function buildTools(
  args: Pick<ChatResilienceArgs, 'deps' | 'userId' | 'sandboxTools'>,
  config: LLMToolConfig,
  model: unknown,
  providerTools: ToolSet = {},
): ToolSet {
  return {
    ...buildReadTools(args.deps, args.userId, model),
    ...buildPortfolioTools(args.deps, args.userId),
    ...buildAnalysisTools(args.deps, args.userId, config, model),
    ...args.sandboxTools,
    ...providerTools,
  }
}

interface ChatResilienceArgs {
  writer: { write: (chunk: never) => void }
  configs: ChatModelConfig[]
  deps: ToolDeps
  userId: string
  accessToken: string
  messages: UIMessage[]
  signal: AbortSignal
  env: Env
  requestId: string
  runId: string
  sequence: number
  sandboxTools: ToolSet
  watchlist: WatchlistRequestItem[]
  marketWatchCache: unknown
}

async function runChatWithResilience(args: ChatResilienceArgs): Promise<void> {
  const selectedCodes = selectMarketWatchCodes(args.watchlist, recentUserQuery(args.messages))
  const marketWatch = await fetchMarketWatchSnapshot(args.deps, args.userId, selectedCodes, args.marketWatchCache)
  if (marketWatch.state !== 'empty') writeMarketWatchStatus(args.writer, marketWatch)
  const marketWatchContext = formatMarketWatchContext(marketWatch)
  // 时间取本轮实测，交易日用行情时间戳证实 —— 节假日算不出来，只能观测。
  const clock = resolveSessionClock(new Date())
  const sessionClockContext = formatSessionClockContext(
    clock,
    assessTradingDay(clock, marketWatch.state === 'ready' ? marketWatch.quotes.map((quote) => quote.asOf) : []),
  )
  let lastError: unknown = new Error('没有可用的模型配置')
  for (let index = 0; index < args.configs.length; index += 1) {
    const config = args.configs[index]
    if (!config) continue
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await runChatAttempt(args, config, marketWatchContext, sessionClockContext)
        return
      } catch (error) {
        lastError = error
        const started = Boolean((error as { outputStarted?: boolean }).outputStarted)
        const retryable = isRetryableModelError(error)
        const nextConfig = args.configs[index + 1]
        const canRetry = !started && retryable && attempt < 2
        const canFallback = !started && retryable && !canRetry && Boolean(nextConfig)
        if (args.signal.aborted || started || (!canRetry && !canFallback)) throw error
        writeModelStatus(args.writer, canRetry ? {
          phase: 'retrying', model: config.model, attempt,
        } : {
          phase: 'fallback', model: config.model, attempt, nextModel: nextConfig?.model,
        })
        await waitForRetry(attempt, args.signal)
        if (canFallback) break
      }
    }
  }
  throw lastError
}

function recentUserQuery(messages: UIMessage[]): string {
  return messages
    .filter((message) => message.role === 'user')
    .slice(-3)
    .map((message) => JSON.stringify(message))
    .join('\n')
}

async function runChatSegment(
  args: ChatResilienceArgs,
  system: string,
  modelMessages: any[],
  tools: any,
  maxSteps: number,
  segmentIndex: number,
  resolved: ReturnType<typeof resolveChatLanguageModel>,
  modelName: string,
) {
  const result = streamText({
    model: resolved.model,
    system,
    messages: modelMessages,
    tools,
    maxOutputTokens: resolved.maxOutputTokens ?? CHAT_MAX_OUTPUT_TOKENS,
    stopWhen: stepCountIs(maxSteps),
    abortSignal: args.signal,
    experimental_toolApprovalSecret: getToolApprovalSecret(args.env),
    providerOptions: {
      openai: {
        // DeepSeek Responses is stateless and always allows parallel tools.
        ...(resolved.transport === 'responses' ? { store: false } : { parallelToolCalls: false }),
      },
    },
  })

  const pending: UIMessageChunk[] = []
  const openToolCalls = new Set<string>()
  let hasToolApproval = false
  let hasIncompleteToolCall = false
  let outputStarted = false
  const streamStartedAt = Date.now()
  const generationClock = createModelGenerationClock(streamStartedAt)
  const progressTracker = createStreamProgressTracker({
    model: modelName,
    onStage: (progress) => writeStageProgress(args.writer, progress),
    onEvent: (event) => writeRunEvent(args, event),
  })

  for await (const chunk of result.toUIMessageStream({
    onError: (error) => { throw error },
    sendStart: segmentIndex === 0,
    sendFinish: false,
  })) {
    if (chunk.type === 'error') throw new Error(chunk.errorText)
    if (chunk.type === 'tool-input-start') openToolCalls.add(chunk.toolCallId)
    if (chunk.type === 'tool-input-available' || chunk.type === 'tool-input-error') openToolCalls.delete(chunk.toolCallId)
    if (chunk.type === 'tool-input-error') hasIncompleteToolCall = true
    if (chunk.type === 'tool-approval-request') hasToolApproval = true
    generationClock.onChunkType(chunk.type)
    progressTracker.handleChunk(chunk)
    pending.push(chunk)
    if (isVisibleChatChunk(chunk)) {
      outputStarted = true
      flushChunks(args.writer, pending)
    }
  }
  flushChunks(args.writer, pending)
  hasIncompleteToolCall ||= openToolCalls.size > 0

  const [finishReason, steps, response, totalUsage] = await Promise.all([
    result.finishReason,
    result.steps,
    result.response,
    result.totalUsage,
  ])
  writeLlmUsage(args.writer, totalUsage, generationClock.finalize(), segmentIndex)

  return {
    finishReason,
    steps,
    responseMessages: response.messages,
    hasToolApproval,
    hasIncompleteToolCall,
    outputStarted,
  }
}


function writeLlmUsage(
  writer: ChatResilienceArgs['writer'],
  totalUsage: {
    inputTokens?: number | undefined
    outputTokens?: number | undefined
    cachedInputTokens?: number | undefined
    inputTokenDetails?: {
      cacheReadTokens?: number | undefined
      cacheWriteTokens?: number | undefined
    }
  } | undefined,
  generationMs: number,
  segmentIndex: number,
): void {
  const inputTokens = totalUsage?.inputTokens ?? 0
  const outputTokens = totalUsage?.outputTokens ?? 0
  const cacheReadTokens = totalUsage?.inputTokenDetails?.cacheReadTokens
    ?? totalUsage?.cachedInputTokens
    ?? 0
  const cacheWriteTokens = totalUsage?.inputTokenDetails?.cacheWriteTokens ?? 0
  const cacheReported = totalUsage != null && (
    totalUsage.inputTokenDetails?.cacheReadTokens != null
    || totalUsage.inputTokenDetails?.cacheWriteTokens != null
    || totalUsage.cachedInputTokens != null
  )
  const metrics = buildLlmUsageMetrics({
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    generationMs,
    cacheReported,
    segmentIndex,
  })
  writer.write({ type: 'data-llm-usage', data: metrics, transient: true } as never)
}

function buildChatSystemPrompt(transport: 'chat' | 'responses'): string {
  // 观察篮行情不得拼进 system：价/fetchedAt 一变会打爆整段 prompt cache。
  return buildStableChatSystemPrompt({
    rolePrompt: WYCKOFF_CHAT_SYSTEM_PROMPT,
    webSearchGuidance: transport === 'responses' ? WEB_SEARCH_GUIDANCE : '',
  })
}

/** 当轮消息：历史前缀 + 挂在末尾的时间和行情。 */
async function buildTurnModelMessages(
  args: ChatResilienceArgs,
  resolved: ReturnType<typeof resolveChatLanguageModel>,
  tools: any,
  sessionClockContext: string,
  marketWatchContext: string,
) {
  const recentMessages = removeSupersededToolApprovals(args.messages.slice(-120))
  const normalizedMessages = resolved.transport === 'chat'
    ? sanitizeMessagesForChatTransport(recentMessages)
    : recentMessages
  const modelMessages = await convertToModelMessages(normalizedMessages, {
    tools,
    ignoreIncompleteToolCalls: true,
  })
  // 时间与行情都作为当轮额外 user 消息挂在末尾，不改写 system / 历史前缀。
  // 时间每轮都变，写进 system 等于每轮击穿 prompt cache。
  return appendMarketWatchModelMessage(
    appendMarketWatchModelMessage(modelMessages, sessionClockContext),
    marketWatchContext,
  )
}

function resolveAttemptModel(config: ChatModelConfig) {
  const nestedFetch = config.provider === 'gemini' || config.provider === 'muse'
    ? createProviderFetch(config.provider, config.tool_reasoning_level || config.reasoning_level)
    : undefined
  return resolveChatLanguageModel(
    config,
    createProviderFetch(config.provider, config.reasoning_level),
    nestedFetch,
  )
}

async function runChatAttempt(args: ChatResilienceArgs, config: ChatModelConfig, marketWatchContext: string, sessionClockContext: string): Promise<void> {
  writeRunEvent(args, { type: 'model_started', label: `开始使用 ${config.model}` })
  writeStageProgress(args.writer, { stage: 'model', state: 'started', phase: 'thinking', message: '正在理解请求', startedAt: Date.now(), model: config.model })
  let succeeded = false
  let outputStarted = false
  try {
    const resolved = resolveAttemptModel(config)
    const tools = buildTools(args, config, resolved.nestedModel, resolved.providerTools)
    let modelMessages = await buildTurnModelMessages(args, resolved, tools, sessionClockContext, marketWatchContext)
    let continuationCount = 0
    let totalSteps = 0
    let segmentIndex = 0
    let finalFinishReason = 'stop'

    const system = buildChatSystemPrompt(resolved.transport)

    while (true) {
      const remainingSteps = CHAT_MAX_TOTAL_STEPS - totalSteps
      if (remainingSteps <= 0) throw new Error(continuationLimitMessage('step-limit'))
      const segmentMaxSteps = Math.min(CHAT_MAX_STEPS, remainingSteps)
      
      const segment = await runChatSegment(
        args,
        system,
        modelMessages,
        tools,
        segmentMaxSteps,
        segmentIndex,
        resolved,
        config.model,
      )

      if (segment.outputStarted) {
        outputStarted = true
      }

      totalSteps += segment.steps.length
      finalFinishReason = segment.finishReason
      
      const lastStep = segment.steps.at(-1)
      const decision = decideAgentLoop({
        finishReason: segment.finishReason,
        stepCount: segment.steps.length,
        maxSteps: segmentMaxSteps,
        hasToolCalls: Boolean(lastStep?.toolCalls.length),
        hasToolApproval: segment.hasToolApproval,
        hasIncompleteToolCall: segment.hasIncompleteToolCall,
      })

      if (decision.kind === 'error') throw new Error(decision.message)
      if (decision.kind === 'continue') {
        if (continuationCount >= CHAT_MAX_AUTO_CONTINUATIONS || totalSteps >= CHAT_MAX_TOTAL_STEPS) {
          throw new Error(continuationLimitMessage(decision.reason))
        }
        if (!segment.responseMessages.length) throw new Error(continuationLimitMessage(decision.reason))
        modelMessages = [
          ...modelMessages,
          ...(segment.responseMessages as typeof modelMessages),
          { role: 'user', content: CHAT_CONTINUATION_PROMPT },
        ]
        continuationCount += 1
        segmentIndex += 1
        writeRunEvent(args, {
          type: 'agent_continuation',
          label: decision.reason === 'output-length' ? '回答达到单段上限，继续生成' : '工具步骤达到单段上限，继续执行',
        })
        continue
      }
      break
    }
    args.writer.write({ type: 'finish', finishReason: finalFinishReason } as never)
    succeeded = true
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      outputStarted,
    })
  } finally {
    writeStageProgress(args.writer, { stage: 'model', state: 'completed', success: succeeded, model: config.model })
    writeRunEvent(args, { type: succeeded ? 'model_completed' : 'model_failed', label: succeeded ? '模型分析完成' : '模型分析失败' })
  }
}

function flushChunks(writer: ChatResilienceArgs['writer'], chunks: UIMessageChunk[]): void {
  while (chunks.length > 0) writer.write(chunks.shift() as never)
}

function isVisibleChatChunk(chunk: UIMessageChunk): boolean {
  return chunk.type === 'text-start' || chunk.type === 'text-delta' || chunk.type === 'reasoning-start' || chunk.type === 'reasoning-delta' || chunk.type === 'tool-input-start' || chunk.type === 'tool-input-available' || chunk.type === 'tool-input-error' || chunk.type === 'tool-output-available' || chunk.type === 'tool-output-error' || chunk.type === 'tool-approval-request'
}

function writeModelStatus(writer: ChatResilienceArgs['writer'], status: { phase: 'retrying' | 'fallback'; model: string; attempt: number; nextModel?: string }): void {
  writer.write({ type: 'data-model-status', data: { kind: 'model', ...status }, transient: true } as never)
}

function writeStageProgress(
  writer: ChatResilienceArgs['writer'],
  progress: StreamStageProgressPayload,
): void {
  writer.write({ type: 'data-stage-progress', data: { kind: 'stage', ...progress }, transient: true } as never)
}

function writeMarketWatchStatus(writer: ChatResilienceArgs['writer'], snapshot: MarketWatchSnapshot): void {
  writer.write({ type: 'data-market-watch', data: snapshot, transient: true } as never)
}

function writeRunEvent(
  args: ChatResilienceArgs,
  event: StreamRunEventPayload,
): void {
  args.sequence += 1
  args.writer.write({
    type: 'data-run-event',
    data: {
      runId: args.runId,
      sequence: args.sequence,
      type: event.type,
      label: event.label,
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      durationMs: event.durationMs,
      errorMessage: event.errorMessage,
      timestamp: new Date().toISOString(),
    },
    transient: true,
  } as never)
}

function isRetryableModelError(error: unknown): boolean {
  const status = providerStatusCode(error)
  if (status == null) return true
  return status === 408 || status === 409 || status === 429 || status >= 500
}

async function waitForRetry(attempt: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, attempt * 350)
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
  })
}

const READ_TOOL_TIMEOUT_MS = 25_000
const LLM_TOOL_TIMEOUT_MS = 120_000

function buildReadTools(deps: ToolDeps, userId: string, model: unknown) {
  return {
    search_stock: tool({ description: '搜索股票，支持代码或名称。', inputSchema: z.object({ query: z.string() }), execute: ({ query }) => withToolTimeout('search_stock', READ_TOOL_TIMEOUT_MS, () => execSearchStock(deps, userId, query)) }),
    view_portfolio: tool({ description: '查看用户当前持仓列表和可用资金。', inputSchema: z.object({}), execute: () => withToolTimeout('view_portfolio', READ_TOOL_TIMEOUT_MS, () => execViewPortfolio(deps, userId)) }),
    market_overview: tool({ description: '查看当前/最新大盘行情信号。', inputSchema: z.object({}), execute: () => withToolTimeout('market_overview', READ_TOOL_TIMEOUT_MS, () => execMarketOverview(deps)) }),
    market_history: tool({ description: '回看美股/加密货币基准过去N个交易日K线（TradingView），分析量价关系和威科夫阶段。', inputSchema: z.object({ days: z.number().nullable(), index: z.enum(['spy', 'qqq', 'iwm', 'vix', 'btc', 'eth']).nullable() }), execute: ({ days, index }) => withToolTimeout('market_history', LLM_TOOL_TIMEOUT_MS, () => execMarketHistory(deps, userId, model, days ?? 100, index ?? 'spy')) }),
    query_recommendations: tool({ description: '查询形态复盘记录。', inputSchema: z.object({ limit: z.number() }), execute: ({ limit }) => withToolTimeout('query_recommendations', READ_TOOL_TIMEOUT_MS, () => execQueryRecommendations(deps, limit)) }),
    query_attribution: tool({ description: '查询远端策略归因治理器、operator_summary、latest_policy_display、latest_execution_summary、promotion_checklist 和 latest_operations；本地 --no-write 报告需走 CLI/MCP。', inputSchema: z.object({ limit: z.number() }), execute: ({ limit }) => withToolTimeout('query_attribution', READ_TOOL_TIMEOUT_MS, () => execQueryAttribution(deps, limit)) }),
  }
}

function buildPortfolioTools(deps: ToolDeps, userId: string) {
  return {
    plan_portfolio_update: tool({ description: '生成调仓方案（不执行）。', inputSchema: PORTFOLIO_UPDATE_SCHEMA.extend({ reason: z.string().nullable() }), execute: formatPortfolioPlan }),
    execute_portfolio_update: tool({ description: '执行调仓。此工具必须经过用户审批。新增必须带合法建仓日 buy_dt（YYYYMMDD 或 YYYY-MM-DD），改股数/成本不要传 buy_dt；update 目标不存在时报错，不会新建。', inputSchema: PORTFOLIO_UPDATE_SCHEMA, needsApproval: true, execute: ({ action, code, name, shares, cost_price, stop_loss, buy_dt }) => withToolTimeout('execute_portfolio_update', READ_TOOL_TIMEOUT_MS, () => execExecutePortfolioUpdate(deps, userId, action, code, name, shares, cost_price, stop_loss, buy_dt)) }),
  }
}

function buildAnalysisTools(deps: ToolDeps, userId: string, config: LLMToolConfig, model: unknown) {
  return {
    analyze_stock: tool({ description: '对单只股票做威科夫深度诊断。', inputSchema: z.object({ code: z.string(), name: z.string().nullable() }), outputSchema: ANALYZE_STOCK_OUTPUT_SCHEMA, execute: ({ code, name }) => withToolTimeout('analyze_stock', LLM_TOOL_TIMEOUT_MS, () => execAnalyzeStock(deps, userId, config, model, code, name)) }),
    screen_stocks: tool({ description: '查看最新一期漏斗选股结果。', inputSchema: z.object({}), outputSchema: SCREEN_RESULT_OUTPUT_SCHEMA, execute: () => withToolTimeout('screen_stocks', READ_TOOL_TIMEOUT_MS, () => execScreenStocks(deps)) }),
    generate_ai_report: tool({ description: '为指定股票生成威科夫深度研报。', inputSchema: z.object({ codes: z.array(z.string()) }), execute: ({ codes }) => withToolTimeout('generate_ai_report', LLM_TOOL_TIMEOUT_MS, () => execGenerateAiReport(deps, userId, config, model, codes)) }),
    generate_strategy_decision: tool({ description: '基于当前持仓和市场状态给出操作建议。', inputSchema: z.object({}), outputSchema: STRATEGY_DECISION_OUTPUT_SCHEMA, execute: () => withToolTimeout('generate_strategy_decision', LLM_TOOL_TIMEOUT_MS, () => execStrategyDecision(deps, userId, model)) }),
    intraday_analysis: tool({ description: '盘中多周期分析。', inputSchema: z.object({ code: z.string() }), execute: ({ code }) => withToolTimeout('intraday_analysis', READ_TOOL_TIMEOUT_MS, () => execIntradayAnalysis(deps, userId, code)) }),
  }
}

const PORTFOLIO_UPDATE_SCHEMA = z.object({
  action: z.enum(['add', 'update', 'delete']),
  code: z.string().describe('美股代码（如 AAPL / NVDA / NASDAQ:AAPL）或加密货币（如 BTCUSDT / ETHUSDT / BINANCE:BTCUSDT）'),
  name: z.string().nullable(),
  shares: z.number().nullable(),
  cost_price: z.number().nullable(),
  stop_loss: z.number().nullable(),
  buy_dt: z.string().nullable().describe('建仓日 YYYYMMDD 或 YYYY-MM-DD；新增必填且须为真实日期，改股数/成本时不要传。update 目标不存在时报错，不会新建'),
})

function formatPortfolioPlan(params: z.infer<typeof PORTFOLIO_UPDATE_SCHEMA> & { reason: string | null }) {
  const actionLabel = { add: '新增', update: '修改', delete: '删除' }[params.action]
  return [
    `📋 **调仓方案**`,
    `- 操作：${actionLabel}`,
    `- 标的：${params.code} ${params.name || ''}`,
    params.shares ? `- 数量：${params.shares}` : '',
    params.cost_price ? `- 价格：$${params.cost_price}` : '',
    params.stop_loss ? `- 止损：$${params.stop_loss}` : '',
    params.reason ? `- 理由：${params.reason}` : '',
    '',
    '⚠️ 请确认是否执行此操作？',
  ].filter(Boolean).join('\n')
}

function normalizeTargetUrl(raw: string): URL | null {
  try {
    const url = new URL(raw)
    return ALLOWED_TARGET_ORIGINS.has(url.origin) ? url : null
  } catch {
    return null
  }
}

function forwardProxyHeaders(headers: HeadersInit | undefined): Headers {
  const source = new Headers(headers)
  const forwarded = new Headers()
  for (const key of ['authorization', 'content-type', 'accept', 'x-api-key', 'anthropic-version']) {
    const value = source.get(key)
    if (value) forwarded.set(key, value)
  }
  forwarded.set('user-agent', 'wyckoff-agent/1.0')
  return forwarded
}

function isGeminiChatCompletion(url: string): boolean {
  return url.startsWith('https://generativelanguage.googleapis.com') && url.includes('/chat/completions')
}

function isSseResponse(response: Response): boolean {
  return /\btext\/event-stream\b/i.test(response.headers.get('content-type') || '')
}

function normalizeStreamError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/Tool results? (are|is) missing for tool calls?/i.test(message)) {
    return '上一次工具调用被中断，请重新发送当前问题。'
  }
  const statusCode = providerStatusCode(error)
  if (statusCode === 503 || /Service temporarily unavailable/i.test(message)) {
    return '模型服务暂时不可用（上游 503）。请稍后重试，或在设置里切换到其他可用模型。'
  }
  if (statusCode === 401 || statusCode === 403) {
    return '模型服务鉴权失败，请检查设置页里的模型 API Key。'
  }
  if (statusCode === 404) {
    return '模型服务找不到当前模型，请检查设置页里的模型名称。'
  }
  return message
}

function providerStatusCode(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null
  const value = error as { statusCode?: unknown; status?: unknown; response?: { status?: unknown } }
  for (const candidate of [value.statusCode, value.status, value.response?.status]) {
    const direct = Number(candidate)
    if (Number.isFinite(direct)) return direct
  }
  const lastError = (error as { lastError?: unknown }).lastError
  if (lastError && typeof lastError === 'object') {
    const nestedValue = lastError as { statusCode?: unknown; status?: unknown; response?: { status?: unknown } }
    for (const candidate of [nestedValue.statusCode, nestedValue.status, nestedValue.response?.status]) {
      const nested = Number(candidate)
      if (Number.isFinite(nested)) return nested
    }
  }
  return null
}
