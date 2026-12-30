import { createClient } from '@supabase/supabase-js'

const supabaseUrl = String(import.meta.env.VITE_SUPABASE_URL || '').trim()
const supabaseAnonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim()

export const isSelfHostWeb =
  String(import.meta.env.VITE_SELFHOST || '').trim() === 'true' || !supabaseUrl || !supabaseAnonKey

// Avoid crashing createClient when running pure self-host mode without Supabase.
export const supabase = createClient(
  supabaseUrl || 'http://127.0.0.1:54321',
  supabaseAnonKey || 'selfhost-local-placeholder-key',
  {
    auth: {
      autoRefreshToken: !isSelfHostWeb,
      detectSessionInUrl: !isSelfHostWeb,
      persistSession: !isSelfHostWeb,
      storageKey: 'wyckoff-web-auth',
    },
  },
)
