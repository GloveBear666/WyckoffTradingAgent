import type { FundamentalMetric } from '@wyckoff/shared'
import { formatSignedPercent } from '@/lib/format'

function fmtFixed(value: number | undefined, digits = 2, prefix = '', suffix = ''): string {
  return value != null && Number.isFinite(value) ? `${prefix}${value.toFixed(digits)}${suffix}` : '--'
}

export function formatTradingViewContextPrompt(m: FundamentalMetric | null | undefined): string {
  if (!m) return ''
  const lines: string[] = []
  if (m.earnings_release_date || m.earnings_release_next_date) {
    const eps = m.eps_forecast_next_fq != null ? `，预期EPS ${m.eps_forecast_next_fq.toFixed(2)}` : ''
    lines.push(`- 财报日历：上次 ${m.earnings_release_date || '--'} / 下次 ${m.earnings_release_next_date || '--'}${eps}`)
  }
  if (m.premarket_close != null || m.postmarket_close != null) {
    const pre = m.premarket_close != null ? `盘前 ${m.premarket_close.toFixed(2)} (${m.premarket_change != null ? formatSignedPercent(m.premarket_change) : '--'})` : ''
    const post = m.postmarket_close != null ? `盘后 ${m.postmarket_close.toFixed(2)} (${m.postmarket_change != null ? formatSignedPercent(m.postmarket_change) : '--'})` : ''
    lines.push(`- 扩展时段：${[pre, post].filter(Boolean).join(' | ')}`)
  }
  const flow = [
    m.relative_volume_intraday != null ? `盘中量比 ${m.relative_volume_intraday.toFixed(2)}x` : '',
    m.relative_volume_10d != null ? `10日量比 ${m.relative_volume_10d.toFixed(2)}x` : '',
    m.vwap != null ? `VWAP ${m.vwap.toFixed(2)}` : '',
    m.rsi != null ? `RSI ${m.rsi.toFixed(1)}` : '',
    m.adx != null ? `ADX ${m.adx.toFixed(1)}` : '',
    m.atr != null ? `ATR ${m.atr.toFixed(2)}` : '',
  ].filter(Boolean)
  if (flow.length > 0) lines.push(`- 量能与波动：${flow.join(' | ')}`)
  const consensus = [
    m.recommendation_mark != null ? `分析师评分 ${m.recommendation_mark.toFixed(2)}` : '',
    m.price_target_median != null ? `中位目标价 $${m.price_target_median.toFixed(2)}` : '',
    m.debt_to_equity != null ? `D/E ${m.debt_to_equity.toFixed(2)}` : '',
    m.free_cash_flow_margin_ttm != null ? `FCF Margin ${m.free_cash_flow_margin_ttm.toFixed(2)}%` : '',
  ].filter(Boolean)
  if (consensus.length > 0) lines.push(`- 共识与估值：${consensus.join(' | ')}`)
  return lines.length > 0 ? ['TradingView 扩展上下文：', ...lines].join('\n') : ''
}

export function TradingViewContextStrip({ metrics }: { metrics: FundamentalMetric }) {
  const items: Array<{ label: string; value: string; hint?: string }> = []
  if (metrics.earnings_release_next_date || metrics.earnings_release_date) {
    items.push({
      label: '下次财报',
      value: metrics.earnings_release_next_date || '--',
      hint: metrics.eps_forecast_next_fq != null ? `预期 EPS ${metrics.eps_forecast_next_fq.toFixed(2)}` : (metrics.earnings_release_date ? `上次 ${metrics.earnings_release_date}` : undefined),
    })
  }
  if (metrics.premarket_close != null) {
    items.push({
      label: '盘前价格',
      value: fmtFixed(metrics.premarket_close, 2, '$'),
      hint: metrics.premarket_change != null ? formatSignedPercent(metrics.premarket_change) : undefined,
    })
  }
  if (metrics.postmarket_close != null) {
    items.push({
      label: '盘后价格',
      value: fmtFixed(metrics.postmarket_close, 2, '$'),
      hint: metrics.postmarket_change != null ? formatSignedPercent(metrics.postmarket_change) : undefined,
    })
  }
  if (metrics.relative_volume_intraday != null || metrics.relative_volume_10d != null) {
    items.push({
      label: '相对量比 (盘中/10日)',
      value: `${fmtFixed(metrics.relative_volume_intraday, 2, '', 'x')} / ${fmtFixed(metrics.relative_volume_10d, 2, '', 'x')}`,
    })
  }
  if (metrics.vwap != null || metrics.rsi != null || metrics.adx != null) {
    items.push({
      label: 'VWAP / RSI / ADX',
      value: `${fmtFixed(metrics.vwap, 2)} / ${fmtFixed(metrics.rsi, 1)} / ${fmtFixed(metrics.adx, 1)}`,
      hint: metrics.atr != null ? `ATR ${metrics.atr.toFixed(2)}` : undefined,
    })
  }
  if (metrics.recommendation_mark != null || metrics.price_target_median != null) {
    items.push({
      label: '分析师目标 / 评分',
      value: `${fmtFixed(metrics.price_target_median, 2, '$')} / ${fmtFixed(metrics.recommendation_mark, 2)}`,
      hint: metrics.recommendation_mark != null ? '评分 1=强买 5=强卖' : undefined,
    })
  }
  if (metrics.debt_to_equity != null || metrics.free_cash_flow_margin_ttm != null) {
    items.push({
      label: 'D/E · FCF Margin',
      value: `${fmtFixed(metrics.debt_to_equity, 2)} · ${fmtFixed(metrics.free_cash_flow_margin_ttm, 2, '', '%')}`,
    })
  }
  if (items.length === 0) return null
  return (
    <div className="mt-4 border-t border-border/70 pt-4">
      <div className="mb-2 text-xs font-medium text-muted-foreground">TradingView 扩展上下文（财报 · 盘前盘后 · 量能波动 · 共识）</div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((item) => (
          <div key={item.label} className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
            <div className="text-[11px] text-muted-foreground">{item.label}</div>
            <div className="mt-0.5 text-sm font-semibold">{item.value}</div>
            {item.hint && <div className="text-[11px] text-muted-foreground">{item.hint}</div>}
          </div>
        ))}
      </div>
    </div>
  )
}
