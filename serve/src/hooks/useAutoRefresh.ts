import { useEffect, useRef } from 'react'

/** Same pace as the tables screen of the POS. */
export const REFRESH_MS = 30_000
/** Coming back to a tab fires both `focus` and `visibilitychange`: one refresh is enough. */
const SAME_EVENT_MS = 1_000

/**
 * Runs `refresh` every 30 seconds while the screen is visible, and when it comes back into view, gets the
 * focus or is online again. An online payment sends no event, so this is the only way to hear of one.
 * `cameBack` is false for the timer and true when the screen was away and more than the amounts may be old.
 */
export function useAutoRefresh(refresh: (cameBack: boolean) => void, enabled = true) {
  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])

  useEffect(() => {
    if (!enabled) return
    let last = -SAME_EVENT_MS
    const run = (cameBack: boolean) => {
      if (document.visibilityState !== 'visible') return
      const now = performance.now()
      if (now - last < SAME_EVENT_MS) return
      last = now
      refreshRef.current(cameBack)
    }
    const onReturn = () => run(true)
    const timer = window.setInterval(() => run(false), REFRESH_MS)
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
    window.addEventListener('online', onReturn)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('focus', onReturn)
      window.removeEventListener('online', onReturn)
    }
  }, [enabled])
}
