import { describe, expect, it } from 'vitest'
import { cacheControlForStatic, shouldFallbackToSpaIndex } from './selfhost'

describe('selfhost static routing', () => {
  it('allows SPA index fallback only for client routes, never for missing assets or files', () => {
    expect(shouldFallbackToSpaIndex('')).toBe(true)
    expect(shouldFallbackToSpaIndex('index.html')).toBe(true)
    expect(shouldFallbackToSpaIndex('portfolio')).toBe(true)
    expect(shouldFallbackToSpaIndex('settings/models')).toBe(true)

    expect(shouldFallbackToSpaIndex('assets/portfolio-oldhash.js')).toBe(false)
    expect(shouldFallbackToSpaIndex('assets/index-oldhash.css')).toBe(false)
    expect(shouldFallbackToSpaIndex('market-data/us_meta.json')).toBe(false)
    expect(shouldFallbackToSpaIndex('version.json')).toBe(false)
    expect(shouldFallbackToSpaIndex('favicon.svg')).toBe(false)
  })

  it('marks only hashed assets immutable and keeps index/version/metadata no-cache', () => {
    expect(cacheControlForStatic('assets/portfolio-mIQ7Z8u0.js')).toBe('public, max-age=31536000, immutable')
    expect(cacheControlForStatic('index.html')).toBe('no-cache')
    expect(cacheControlForStatic('version.json')).toBe('no-cache')
    expect(cacheControlForStatic('sw.js')).toBe('no-cache')
    expect(cacheControlForStatic('manifest.webmanifest')).toBe('no-cache')
  })
})
