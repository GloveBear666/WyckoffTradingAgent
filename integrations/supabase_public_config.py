"""Supabase public config (self-host: must be explicitly configured via env vars)."""

import os

SUPABASE_ANON_URL = os.getenv("SUPABASE_URL", "").strip()
SUPABASE_ANON_KEY = os.getenv("SUPABASE_KEY", "").strip()
