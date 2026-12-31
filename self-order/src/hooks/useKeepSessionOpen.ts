import { useEffect } from 'react'
import { getStatus, type OrderingContext } from '../lib/api'
import { statusOf } from '../lib/orderErrors'

const EXTEND_EVERY_MS = 5 * 60000
const ACTIVITY = ['pointerdown', 'keydown', 'wheel'] as const

/**
 * Reading the menu makes no request, so the server would count the guest as
 * gone. While they touch the page, ask for the order status now and then: any
 * such read extends an open session. At most once in five minutes (less for a
 * very short timeout), nothing while nobody is there, and no more once the
 * session is closed or its order is settled.
 */
export function useKeepSessionOpen(context: OrderingContext | null) {
  const session = context?.session
  const timeoutMs = (context?.session_idle_timeout_minutes || 30) * 60000

  useEffect(() => {
    if (!session) return
    const every = Math.min(EXTEND_EVERY_MS, timeoutMs / 2)
    let last = Date.now()

    function stop() {
      ACTIVITY.forEach((name) => window.removeEventListener(name, onActivity))
    }

    function onActivity() {
      if (Date.now() - last < every) return
      last = Date.now()
      getStatus(session!)
        .then((status) => {
          if (status.session_status !== 'Active' || status.submitted || status.cancelled) stop()
        })
        .catch((err) => {
          if (statusOf(err) === 403) stop()
        })
    }

    ACTIVITY.forEach((name) => window.addEventListener(name, onActivity, { passive: true }))
    return stop
  }, [session, timeoutMs])
}
