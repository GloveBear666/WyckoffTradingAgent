import { Component, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

const CHUNK_RELOAD_KEY = 'wyckoff.chunk.reload'
const CHUNK_RELOAD_COOLDOWN_MS = 15_000

export function isChunkLoadError(error: unknown): boolean {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '')
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk|ChunkLoadError|text\/html.*MIME/i.test(msg)
}

function tryReloadOnceForChunkError(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0)
    if (Number.isFinite(last) && Date.now() - last < CHUNK_RELOAD_COOLDOWN_MS) return false
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()))
  } catch {
    // Still attempt reload when sessionStorage is unavailable.
  }
  window.location.reload()
  return true
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error) {
    if (isChunkLoadError(error)) tryReloadOnceForChunkError()
  }

  render() {
    if (this.state.error) {
      const chunkError = isChunkLoadError(this.state.error)
      return (
        <div className="flex h-screen items-center justify-center bg-background p-6">
          <div className="max-w-md text-center">
            <h1 className="mb-2 text-lg font-semibold text-foreground">页面渲染出错</h1>
            <p className="mb-4 text-sm text-muted-foreground">
              {chunkError ? '前端资源已更新，请刷新页面加载最新版本。' : this.state.error.message}
            </p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => (chunkError ? window.location.reload() : this.setState({ error: null }))}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
              >
                {chunkError ? '刷新页面' : '重试'}
              </button>
              {!chunkError && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
                >
                  刷新页面
                </button>
              )}
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
