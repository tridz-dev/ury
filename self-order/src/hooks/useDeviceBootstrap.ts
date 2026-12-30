import { useEffect, useState } from 'react'
import { bootstrapDevice, getMenu, getStoredContext, type OrderingContext } from '../lib/api'
import { loadPendingOrder } from '../lib/idempotency'
import { statusOf } from '../lib/orderErrors'
import { sessionWithReceivedOrder } from '../lib/receivedOrder'

// Storage keys for a provisioned kiosk/tablet device's credentials. These
// are set once at provisioning time (out of band — see
// `enroll_device` in the backend, a staff-only endpoint) and persisted
// across sessions so the device can self-bootstrap on every load without a
// QR scan.
const DEVICE_ID_KEY = 'ury_device_id'
const DEVICE_CREDENTIAL_KEY = 'ury_device_credential'

/**
 * The session of a device that was reloaded while an order had no answer: only
 * that session can tell whether the order arrived. A table tablet keeps it in
 * any case, its guests are still there and get their cart back. A kiosk keeps
 * it only to show an order that did arrive, else it starts afresh.
 */
async function unansweredSession(): Promise<OrderingContext | null> {
  const stored = getStoredContext()
  if (stored?.source !== 'Table Tablet') return sessionWithReceivedOrder(['Kiosk'])
  if (!loadPendingOrder(stored.session)) return null
  try {
    await getMenu(stored.session)
    return stored
  } catch (err) {
    if (statusOf(err) !== 403) throw err
    return null
  }
}

/**
 * On mount, checks localStorage for a stored device_id/device_credential
 * pair. If present, bootstraps an ordering session via the device-credential
 * path (as opposed to a QR token). This is a separate concern from
 * `useOrderingSession` — it only answers "is this a provisioned device and,
 * if so, what's its ordering context." A later integration point decides
 * how to combine that with layout selection and the rest of the ordering
 * flow.
 */
export function useDeviceBootstrap() {
  const [isDevice, setIsDevice] = useState(false)
  const [deviceContext, setDeviceContext] = useState<OrderingContext | null>(null)
  /** The context is that of a reloaded page, with an order to show first. */
  const [resumed, setResumed] = useState(false)
  const [deviceLoading, setDeviceLoading] = useState(true)
  const [deviceError, setDeviceError] = useState<string | null>(null)

  useEffect(() => {
    async function init() {
      const deviceId = localStorage.getItem(DEVICE_ID_KEY)
      const deviceCredential = localStorage.getItem(DEVICE_CREDENTIAL_KEY)

      if (!deviceId || !deviceCredential) {
        setIsDevice(false)
        setDeviceLoading(false)
        return
      }

      setIsDevice(true)
      try {
        const unanswered = await unansweredSession()
        setResumed(!!unanswered)
        setDeviceContext(unanswered ?? (await bootstrapDevice(deviceId, deviceCredential)))
      } catch (err) {
        setDeviceError(err instanceof Error ? err.message : 'Unable to bootstrap this device.')
      } finally {
        setDeviceLoading(false)
      }
    }
    init()
  }, [])

  return { isDevice, deviceContext, resumed, deviceLoading, deviceError }
}
