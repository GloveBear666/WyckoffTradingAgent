import { describe, expect, it } from 'vitest'
import { isChunkLoadError } from '../error-boundary'

describe('isChunkLoadError', () => {
  it('detects stale lazy-route dynamic import failures', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:8787/assets/portfolio-old.js'))).toBe(true)
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('ChunkLoadError: Loading chunk 12 failed'))).toBe(true)
  })

  it('does not misclassify ordinary runtime errors', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false)
    expect(isChunkLoadError(new Error('登录已失效，请重新登录'))).toBe(false)
  })
})
