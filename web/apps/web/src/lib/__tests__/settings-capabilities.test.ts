import { describe, expect, it } from 'vitest'
import {
  buildSettingsCapabilityRows,
  summarizeSettingsCapabilities,
  type SettingsCapabilityId,
  type SettingsCapabilityRow,
} from '../settings-capabilities'

function findRow(rows: SettingsCapabilityRow[], id: SettingsCapabilityId): SettingsCapabilityRow {
  const row = rows.find((item) => item.id === id)
  expect(row).toBeDefined()
  return row!
}

describe('settings capabilities', () => {
  it('marks key settings missing when credentials are empty', () => {
    const rows = buildSettingsCapabilityRows({
      tradingview: '',
      savedTradingview: '',
      modelProviderLabel: 'Google Gemini',
      modelConfig: { api_key: '', model: '' },
      savedModelConfig: { api_key: '', model: '' },
    })
    const summary = summarizeSettingsCapabilities(rows)

    expect(findRow(rows, 'market-data').name).toBe('TradingView')
    expect(findRow(rows, 'market-data').status).toBe('missing_config')
    expect(findRow(rows, 'reading-model').status).toBe('missing_config')
    expect(summary).toMatchObject({
      readyCount: 0,
      unsavedCount: 0,
      missingCount: 2,
      totalCount: 2,
      hasCrossMarketKline: false,
      hasReadingModel: false,
      isFullyConfigured: false,
      hasUnsavedChanges: false,
    })
  })

  it('marks filled-but-unsaved credentials as unsaved, not ready', () => {
    const rows = buildSettingsCapabilityRows({
      tradingview: ' tv-session ',
      savedTradingview: '',
      modelProviderLabel: 'Google Gemini',
      modelConfig: { api_key: 'gemini-key', model: 'gemini-2.5-flash' },
      savedModelConfig: { api_key: '', model: '' },
    })
    const market = findRow(rows, 'market-data')
    const model = findRow(rows, 'reading-model')
    const summary = summarizeSettingsCapabilities(rows)

    expect(market.status).toBe('unsaved')
    expect(market.isReady).toBe(false)
    expect(market.isUnsaved).toBe(true)
    expect(model.status).toBe('unsaved')
    expect(summary).toMatchObject({
      readyCount: 0,
      unsavedCount: 2,
      missingCount: 0,
      hasCrossMarketKline: false,
      hasReadingModel: false,
      isFullyConfigured: false,
      hasUnsavedChanges: true,
    })
  })

  it('treats TradingView as ready after saved credentials match the draft', () => {
    const rows = buildSettingsCapabilityRows({
      tradingview: ' tv-session ',
      savedTradingview: 'tv-session',
      modelProviderLabel: 'Meta Muse',
      modelConfig: { api_key: '', model: '' },
      savedModelConfig: { api_key: '', model: '' },
    })
    const market = findRow(rows, 'market-data')
    const summary = summarizeSettingsCapabilities(rows)

    expect(market.status).toBe('ready')
    expect(market.isReady).toBe(true)
    expect(market.priority).toBe('primary')
    expect(summary.hasCrossMarketKline).toBe(true)
    expect(summary.readyCount).toBe(1)
  })

  it('requires both an API key and model name for the reading model', () => {
    const missingModelRows = buildSettingsCapabilityRows({
      tradingview: '',
      savedTradingview: '',
      modelProviderLabel: 'Google Gemini',
      modelConfig: { api_key: 'gemini-key', model: '' },
      savedModelConfig: { api_key: '', model: '' },
    })
    const readyRows = buildSettingsCapabilityRows({
      tradingview: '',
      savedTradingview: '',
      modelProviderLabel: 'Google Gemini',
      modelConfig: { api_key: 'gemini-key', model: 'gemini-2.5-flash' },
      savedModelConfig: { api_key: 'gemini-key', model: 'gemini-2.5-flash' },
    })

    expect(findRow(missingModelRows, 'reading-model').status).toBe('missing_config')
    expect(findRow(readyRows, 'reading-model').status).toBe('ready')
    expect(findRow(readyRows, 'reading-model').badgeLabels).toEqual(['gemini-2.5-flash'])
  })

  it('marks model unsaved when provider switched before save', () => {
    const rows = buildSettingsCapabilityRows({
      tradingview: 'tradingview-public',
      savedTradingview: 'tradingview-public',
      modelProviderLabel: 'Meta Muse',
      modelConfig: { api_key: 'muse-key', model: 'muse-spark-1.3' },
      savedModelConfig: { api_key: 'old-key', model: 'old-model' },
      providerMatchesSaved: false,
    })

    expect(findRow(rows, 'reading-model').status).toBe('unsaved')
    expect(summarizeSettingsCapabilities(rows).hasUnsavedChanges).toBe(true)
  })

  it('summarizes fully configured key settings', () => {
    const rows = buildSettingsCapabilityRows({
      tradingview: 'tradingview-public',
      savedTradingview: 'tradingview-public',
      modelProviderLabel: 'Google Gemini',
      modelConfig: { api_key: 'gemini-key', model: 'gemini-2.5-flash' },
      savedModelConfig: { api_key: 'gemini-key', model: 'gemini-2.5-flash' },
    })

    expect(summarizeSettingsCapabilities(rows)).toMatchObject({
      readyCount: 2,
      unsavedCount: 0,
      missingCount: 0,
      totalCount: 2,
      hasCrossMarketKline: true,
      hasReadingModel: true,
      isFullyConfigured: true,
      hasUnsavedChanges: false,
    })
  })
})
