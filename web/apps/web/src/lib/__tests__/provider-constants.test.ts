import { describe, expect, it } from 'vitest'
import {
  ALLOWED_MODEL_BASE_URLS,
  PROVIDER_BASE_URLS,
  PROVIDER_DEFAULT_MODELS,
  isAllowedModelBaseUrl,
  isSafeProviderBaseUrl,
} from '@wyckoff/shared'

describe('provider constants', () => {
  it('defaults to Google Gemini and Meta Muse official endpoints without 1Route', () => {
    expect(PROVIDER_BASE_URLS.gemini).toBe('https://generativelanguage.googleapis.com/v1beta/openai')
    expect(PROVIDER_BASE_URLS.muse).toBe('https://api.meta.ai/v1')
    expect(PROVIDER_DEFAULT_MODELS.gemini).toBe('gemini-2.5-flash')
    expect(PROVIDER_DEFAULT_MODELS.muse).toBe('muse-spark-1.3')
    expect(ALLOWED_MODEL_BASE_URLS).not.toContain('https://api.1route.dev/v1')
  })

  it('rejects unsafe server-side provider targets and metadata IPs', () => {
    expect(isSafeProviderBaseUrl('https://api.meta.ai/v1')).toBe(true)
    expect(isSafeProviderBaseUrl('https://generativelanguage.googleapis.com/v1beta/openai')).toBe(true)
    expect(isSafeProviderBaseUrl('http://api.openai.com/v1')).toBe(false)
    expect(isSafeProviderBaseUrl('https://127.0.0.1/v1')).toBe(false)
    expect(isSafeProviderBaseUrl('https://169.254.169.254/latest', 'https://169.254.169.254')).toBe(false)
    expect(isSafeProviderBaseUrl('https://user:pass@example.com/v1')).toBe(false)
    expect(isSafeProviderBaseUrl('https://example.com:8443/v1')).toBe(false)
  })

  it('supports explicit self-host custom gateways via extraAllowedOrigins', () => {
    const custom = 'http://127.0.0.1:4000/v1'
    expect(isAllowedModelBaseUrl(custom)).toBe(false)
    expect(isAllowedModelBaseUrl(custom, 'http://127.0.0.1:4000')).toBe(true)
    expect(isSafeProviderBaseUrl(custom, 'http://127.0.0.1:4000')).toBe(true)
  })
})
