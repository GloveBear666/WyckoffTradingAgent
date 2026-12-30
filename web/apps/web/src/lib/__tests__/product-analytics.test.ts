import { describe, expect, it } from 'vitest'
import { installCloudflareWebAnalytics, installPlanetMemberClarity } from '../product-analytics'

describe('product analytics installers (disabled in self-host build)', () => {
  it('never injects Cloudflare Web Analytics or Microsoft Clarity', () => {
    const scripts: unknown[] = []
    const doc = {
      getElementById: () => undefined,
      createElement: () => {
        scripts.push('created')
        return {}
      },
      head: { appendChild: () => scripts.push('appended') },
    }
    installCloudflareWebAnalytics(doc as unknown as Document)
    installPlanetMemberClarity('user-1', doc as unknown as Document, {} as Window)
    expect(scripts).toHaveLength(0)
  })
})
