import { createMiddleware } from 'hono/factory'
import type { Env } from '../app'
import type { AuthContext } from './auth'

// Self-hosted build: no commercial membership paywall.
export const planetMemberMiddleware = createMiddleware<{
  Bindings: Env
  Variables: { auth: AuthContext }
}>(async (_c, next) => {
  await next()
})

export async function isActivePlanetMember(
  _supabase: unknown,
  _userId: string,
): Promise<boolean> {
  return true
}
