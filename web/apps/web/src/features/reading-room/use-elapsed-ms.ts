import { useEffect, useState } from 'react'

export function useElapsedMs(active: boolean, startedAt: number | null | undefined): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!active || startedAt == null) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, startedAt])

  if (!active || startedAt == null) return 0
  return Math.max(0, now - startedAt)
}
