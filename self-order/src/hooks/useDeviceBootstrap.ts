import { createContext, useCallback, useEffect, useState } from 'react'
import { parseFrappeError } from '@ury/core'
import { bootstrapDevice, getCurrentOrder, getMenu, getStoredContext, type OrderingContext } from '../lib/api'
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
  try {
    const id = localStorage.getItem(DEVICE_ID_KEY)
    const credential = localStorage.getItem(DEVICE_CREDENTIAL_KEY)
    return id && credential ? { id, credential } : null
  } catch {
    return null // storage blocked by the browser: not a device we set up
  }
}

/**
 * Opens a new session for the next guest at this device. Provided by whoever
 * opened the current one (App, PortableTabletAssignment); without a provider
 * the page is reloaded, which does the same.
 */
export const DeviceRestartContext = createContext<() => void>(() => nav.load(window.location.href))

/**
 * Opens a session that takes over from an expired one, for the same guest. The
 * page stays as it is, with its cart. Null: this page cannot open one itself.
 */
export const DeviceReopenContext = createContext<(() => Promise<OrderingContext>) | null>(null)

/** A new session with this device's own credentials. */
export async function openDeviceSession(): Promise<OrderingContext> {
  const device = credentials()
  if (!device) throw new Error('This device could not be started. Please contact staff.')
  return bootstrapDevice(device.id, device.credential)
}

/**
 * Replaces a session that ended while the device stood on its welcome screen.
 * `prepare` gets the new session (the kiosk binds the guest's choice to it);
 * only when it succeeds does the device go on, straight to the menu.
 */
export type RenewSession = (prepare: (session: string) => Promise<unknown>) => Promise<void>

/**
 * The session of a device that was reloaded while an order had no answer: only
 * that session can tell whether the order arrived. A table tablet keeps it in
 * any case, and also with an order placed: its guests are still there. A kiosk keeps
 * it only to show an order that did arrive, else it starts afresh.
 *
 * A reload during an order and the next guest are told apart by what is left in
 * sessionStorage: a reload keeps the stored session and its order,
 * while `resetSession` (New Order, Done, idle timeout) removes both first. So
 * after a reset there is nothing to find here and a new session is opened.
 */
async function unansweredSession(): Promise<OrderingContext | null> {
  const stored = getStoredContext()
  if (stored?.source !== 'Table Tablet') return sessionWithReceivedOrder(['Kiosk'])
  const pending = loadPendingOrder(stored.session)
  try {
    await getMenu(stored.session)
    // An order that did arrive is kept too: without it the guest could no longer see or pay it.
    return pending || (await getCurrentOrder(stored.session)).invoice ? stored : null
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
  /** The welcome steps are behind the guest: a reloaded page with an order to show, or a renewed session. */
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
        const fallback = 'Unable to bootstrap this device.'
        // A refusal by the server is a plain object with the reason in it.
        setDeviceError(err instanceof Error ? err.message : typeof err === 'object' ? parseFrappeError(err, fallback) : fallback)
      } finally {
        setDeviceLoading(false)
      }
    }
    init()
  }, [])

  useEffect(open, [open])

  const renew = useCallback<RenewSession>(async (prepare) => {
    const context = await openDeviceSession()
    await prepare(context.session)
    setResumed(true)
    setDeviceContext(context)
  }, [])

  return { isDevice, deviceContext, resumed, deviceLoading, deviceError, restart: open, renew }
}
