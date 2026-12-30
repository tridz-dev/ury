import { createContext, useCallback, useEffect, useState } from 'react'
import { bootstrapDevice, getMenu, getStoredContext, type OrderingContext } from '../lib/api'
import { loadPendingOrder } from '../lib/idempotency'
import { nav } from '../lib/nav'
import { statusOf } from '../lib/orderErrors'
import { sessionWithReceivedOrder } from '../lib/receivedOrder'

// Storage keys for a provisioned kiosk/tablet device's credentials. These
// are set once at provisioning time (out of band — see
// `enroll_device` in the backend, a staff-only endpoint) and persisted
// across sessions so the device can self-bootstrap on every load without a
// QR scan.
const DEVICE_ID_KEY = 'ury_device_id'
const DEVICE_CREDENTIAL_KEY = 'ury_device_credential'

function credentials(): { id: string; credential: string } | null {
  const id = localStorage.getItem(DEVICE_ID_KEY)
  const credential = localStorage.getItem(DEVICE_CREDENTIAL_KEY)
  return id && credential ? { id, credential } : null
}

/**
 * Opens a new session for the next guest at this device. Provided by whoever
 * opened the current one (App, PortableTabletAssignment); without a provider
 * the page is reloaded, which does the same.
 */
export const DeviceRestartContext = createContext<() => void>(() => nav.load(window.location.href))

/**
 * The session of a device that was reloaded while an order had no answer: only
 * that session can tell whether the order arrived. A table tablet keeps it in
 * any case, its guests are still there and get their cart back. A kiosk keeps
 * it only to show an order that did arrive, else it starts afresh.
 *
 * A reload during an order and the next guest are told apart by what is left in
 * sessionStorage: a reload keeps the stored session and its unanswered order,
 * while `resetSession` (New Order, Done, idle timeout) removes both first. So
 * after a reset there is nothing to find here and a new session is opened.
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
  // Known on the first render: a device that starts as a phone page for one
  // frame would let that page look up, and use up, the unanswered order.
  const [isDevice] = useState(() => credentials() !== null)
  const [deviceContext, setDeviceContext] = useState<OrderingContext | null>(null)
  /** The context is that of a reloaded page, with an order to show first. */
  const [resumed, setResumed] = useState(false)
  const [deviceLoading, setDeviceLoading] = useState(true)
  const [deviceError, setDeviceError] = useState<string | null>(null)

  const open = useCallback(() => {
    async function init() {
      const device = credentials()
      if (!device) {
        setDeviceLoading(false)
        return
      }

      setDeviceLoading(true)
      setDeviceError(null)
      try {
        const unanswered = await unansweredSession()
        setResumed(!!unanswered)
        setDeviceContext(unanswered ?? (await bootstrapDevice(device.id, device.credential)))
      } catch (err) {
        setDeviceError(err instanceof Error ? err.message : 'Unable to bootstrap this device.')
      } finally {
        setDeviceLoading(false)
      }
    }
    init()
  }, [])

  useEffect(open, [open])

  return { isDevice, deviceContext, resumed, deviceLoading, deviceError, restart: open }
}
