export const SLOW_TOOL_THRESHOLD_MS = 15_000

export const TOOL_DISPLAY_LABELS: Record<string, string> = {
  search_stock: '搜索股票',
  view_portfolio: '查看持仓',
  market_overview: '大盘水温',
  market_history: '大盘回看',
  query_recommendations: '威科夫形态复盘',
  query_attribution: '策略归因',
  plan_portfolio_update: '调仓方案',
  execute_portfolio_update: '执行调仓',
  analyze_stock: '个股诊断',
  screen_stocks: '漏斗选股',
  generate_ai_report: 'AI 研报',
  generate_strategy_decision: '策略建议',
  intraday_analysis: '盘中分析',
  run_python_research: '隔离研究计算',
  web_search: '联网搜索',
}

export const TOOL_SOURCE_LABELS: Record<string, string> = {
  search_stock: 'TradingView 搜索',
  view_portfolio: '本地持仓库',
  market_overview: '数据库信号',
  market_history: 'TradingView + 模型分析',
  query_recommendations: '历史复盘库',
  query_attribution: '远端归因库',
  plan_portfolio_update: '本地生成方案',
  execute_portfolio_update: '写入持仓库',
  analyze_stock: 'TradingView + 模型分析',
  screen_stocks: '历史候选库',
  generate_ai_report: 'TradingView + 模型研报',
  generate_strategy_decision: '持仓库 + 模型分析',
  intraday_analysis: 'TradingView 盘中数据',
  run_python_research: 'Python 沙箱',
  web_search: '联网检索',
}

export function getToolDisplayLabel(toolName: string): string {
  return TOOL_DISPLAY_LABELS[toolName] || toolName
}

export function toolExecutionSource(toolName: string): string | null {
  return TOOL_SOURCE_LABELS[toolName] || null
}

export function localizeRunEventLabel(label: string, toolName?: string): string {
  const raw = label.trim()
  if (toolName) {
    const localized = getToolDisplayLabel(toolName)
    if (localized !== toolName && raw.includes(toolName)) {
      return raw.replaceAll(toolName, localized)
    }
  }
  const match = raw.match(/^(读取|准备)\s+([a-z0-9_]+)$/i)
  if (match) {
    const prefix = match[1]
    const name = match[2] || ''
    return `${prefix} ${getToolDisplayLabel(name)}`
  }
  return raw
}

export function formatElapsedMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0s'
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}
