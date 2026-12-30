import { useEffect } from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { getSelfHostAuthToken } from '@/lib/api-url'
import { isSelfHostWeb, supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'

const SELFHOST_USER = {
  id: 'selfhost-local',
  email: 'selfhost@local',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-01-01T00:00:00.000Z',
} as unknown as User

function buildSelfHostSession(): Session {
  return {
    access_token: getSelfHostAuthToken() || 'selfhost-local',
    refresh_token: '',
    token_type: 'bearer',
    expires_in: 86400 * 365,
    user: SELFHOST_USER,
  } as unknown as Session
}

export function useSupabaseAuth() {
  const setAuth = useAuthStore((s) => s.setAuth)

  useEffect(() => {
    if (isSelfHostWeb) {
      setAuth(SELFHOST_USER, buildSelfHostSession())
      return
    }
    let active = true
    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (active) setAuth(session?.user ?? null, session)
      })
      .catch(() => {
        if (active) setAuth(null, null)
      })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setAuth(session?.user ?? null, session)
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [setAuth])
}
