import { useCallback, useEffect, useRef, useState } from 'react'
import { getCustomerOrderStatus, getStatus, type CustomerKitchenStatus, type OrderStatus } from '../lib/api'
import { mapOrderError } from '../lib/orderErrors'
import { deriveStage, isTerminal, type OrderStage } from '../lib/orderStage'

export const TRACKING_INTERVAL_MS = 15000

export interface OrderTracking {
  stage: OrderStage | null
  status: OrderStatus | null
  /** When `status` was asked for (ms), 0 before the first answer. */
  statusAt: number
  kitchen: CustomerKitchenStatus | null
  /** Set when the last poll failed; the last known stage stays. */
  error: string | null
  /** False once the order is paid or the session cannot be read any more. */
  polling: boolean
}

/**
 * Poll the order's progress every 15 seconds while `enabled`. Polling stops
 * when the order reaches a terminal stage (paid) or the session is gone, and
 * pauses while the tab is hidden (one refresh on return).
 */
export function useOrderTracking(session: string | null, enabled: boolean): OrderTracking {
  const [kitchen, setKitchen] = useState<CustomerKitchenStatus | null>(null)
  const [status, setStatus] = useState<OrderStatus | null>(null)
  const [statusAt, setStatusAt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const inFlight = useRef(false)

  const refresh = useCallback(async () => {
    if (!session || inFlight.current) return
    inFlight.current = true
    const askedAt = Date.now()
    try {
      const [k, s] = await Promise.all([getCustomerOrderStatus(session), getStatus(session)])
      setKitchen(k)
      setStatus(s)
      setStatusAt(askedAt)
      setError(null)
      if (isTerminal(deriveStage(k, s))) setDone(true)
    } catch (err) {
      const mapped = mapOrderError(err)
      setError(mapped.message)
      if (mapped.kind === 'session-expired') setDone(true)
    } finally {
      inFlight.current = false
    }
  }, [session])

  useEffect(() => {
    if (!enabled || !session || done) return
    let timer: ReturnType<typeof setInterval> | null = null

    function start() {
      if (timer) return
      refresh()
      timer = setInterval(refresh, TRACKING_INTERVAL_MS)
    }
    function stop() {
      if (timer) clearInterval(timer)
      timer = null
    }
    function onVisibility() {
      if (document.hidden) stop()
      else start()
    }

    if (!document.hidden) start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, session, done, refresh])

  return {
    stage: deriveStage(kitchen, status),
    status,
    statusAt,
    kitchen,
    error,
    polling: enabled && !done,
  }
}
