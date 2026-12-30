const LOCAL_API_URL = 'http://127.0.0.1:8787'
const SELFHOST_TOKEN_STORAGE_KEY = 'wyckoff:selfhost-auth-token'

export type ApiUrlEnv = {
  VITE_API_URL?: string
  DEV: boolean
}

export function apiUrl(path: `/api/${string}`, env: ApiUrlEnv = import.meta.env): string {
  const configured = env.VITE_API_URL?.trim()
  if (configured) return `${configured.replace(/\/$/, '')}${path}`
  if (env.DEV) return `${LOCAL_API_URL}${path}`
  return path
}

export function getSelfHostAuthToken(): string {
  try {
    return globalThis.sessionStorage?.getItem(SELFHOST_TOKEN_STORAGE_KEY)?.trim() || ''
  } catch {
    return ''
  }
}

export function setSelfHostAuthToken(token: string): void {
  try {
    const clean = token.trim()
    if (clean) globalThis.sessionStorage?.setItem(SELFHOST_TOKEN_STORAGE_KEY, clean)
    else globalThis.sessionStorage?.removeItem(SELFHOST_TOKEN_STORAGE_KEY)
  } catch {
    // Ignore storage errors in non-browser or restricted environments.
  }
}

export function selfHostAuthHeaders(init?: HeadersInit): Headers {
  const headers = new Headers(init)
  const token = getSelfHostAuthToken()
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`)
  }
  return headers
}

export async function apiFetch(path: `/api/${string}`, init?: RequestInit): Promise<Response> {
  const url = apiUrl(path)
  const resp = await fetch(url, { ...init, headers: selfHostAuthHeaders(init?.headers) })
  if (resp.status !== 401 || typeof window === 'undefined' || typeof window.prompt !== 'function') {
    return resp
  }
  const entered = window.prompt('此自托管服务已开启访问鉴权，请输入 SELFHOST_AUTH_TOKEN：')
  if (!entered?.trim()) return resp
  setSelfHostAuthToken(entered)
  return fetch(url, { ...init, headers: selfHostAuthHeaders(init?.headers) })
}

export function toWebSocketUrl(httpUrl: string, pageOrigin?: string): string {
  if (httpUrl.startsWith('http://') || httpUrl.startsWith('https://')) {
    return httpUrl.replace(/^http/, 'ws')
  }
  if (pageOrigin) return `${pageOrigin.replace(/^http/, 'ws')}${httpUrl}`
  return httpUrl
}

export function apiWsUrl(path: `/api/${string}`, env: ApiUrlEnv = import.meta.env): string {
  return toWebSocketUrl(apiUrl(path, env), globalThis.location?.origin)
}
