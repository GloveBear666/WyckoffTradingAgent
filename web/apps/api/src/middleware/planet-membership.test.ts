import { describe, expect, it } from 'vitest'
import { isActivePlanetMember } from './planet-membership'

describe('planet membership middleware (self-host: paywall removed)', () => {
  it('always allows access in self-host mode without querying commercial planet tables', async () => {
    await expect(isActivePlanetMember(null as never, 'selfhost-local')).resolves.toBe(true)
  })
})
