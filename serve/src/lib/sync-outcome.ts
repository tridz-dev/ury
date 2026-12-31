import type { SyncOrderRequest, SyncOrderResponse } from './order-api'
import { getSyncedInvoiceName, isSyncFailure } from './order-api'
import { apiErrorMessage } from './api-error'
import { NoAnswerError } from './time-limit'
import { DELIVERY } from '../data/order-types'

/**
 * Backend `sync_order` (`ury_order.py`):
 * - Success → `return invoice.as_dict()` (always includes POS Invoice `name`)
 * - Soft reject → `return {"status": "Failure"}` (no invoice name)
 * - Hard fail (e.g. KOT creation after 3e879f4b) → `frappe.throw`, request rolls back
 * Frappe wraps the return value as `{ message: <return> }` from `call.post`.
 */

export type SyncOutcome =
  | { kind: 'success'; invoiceName: string }
  | { kind: 'failure' }
  | { kind: 'uncertain' }

/** Unwrap `{ message }` from call.post, or accept the raw sync return. */
export function unwrapSyncMessage(result: unknown): SyncOrderResponse | null | undefined {
  if (result == null) return result
  if (typeof result !== 'object') return null
  if ('message' in result) {
    return (result as { message: SyncOrderResponse }).message
  }
  return result as SyncOrderResponse
}

export function classifySyncOutcome(result: unknown): SyncOutcome {
  const message = unwrapSyncMessage(result)
  if (isSyncFailure(message)) return { kind: 'failure' }
  const invoiceName = getSyncedInvoiceName(message ?? null)
  if (invoiceName) return { kind: 'success', invoiceName }
  return { kind: 'uncertain' }
}

/**
 * An error the server gave to a first send means that nothing was saved: it rolled back. No answer, a timeout
 * or a crash can still hide a saved order.
 *
 * An error to a repeated send says nothing about the first one (it may still be running, or the login has
 * ended), so that stays unclear. Only a failed kitchen ticket is certain: the server gets there after it has
 * looked for the first send.
 */
export function classifySyncThrownError(
  error: unknown,
  isRepeat = false
): {
  kind: 'failure' | 'uncertain'
  message: string
} {
  const message = apiErrorMessage(error, '')
  if (/Failed to create kitchen order ticket/i.test(message) || /KOT Creation Failed/i.test(message)) {
    return { kind: 'failure', message }
  }
  const status = (error as { httpStatus?: unknown } | null)?.httpStatus
  if (!isRepeat && typeof status === 'number' && status >= 400 && status < 500 && status !== 408) {
    return { kind: 'failure', message }
  }
  return { kind: 'uncertain', message }
}

/**
 * Whether a split or a move may have been done although it failed here: no answer, a timeout or a crash.
 * The server cannot tell a second try from a new one, so none is offered.
 */
export function isUnanswered(error: unknown): boolean {
  if (error instanceof NoAnswerError) return true
  const status = (error as { httpStatus?: unknown } | null)?.httpStatus
  return typeof status === 'number' && (status < 400 || status === 408 || status >= 500)
}

/** The page an order was sent from: the table name, `takeaway` or `delivery`. */
export const sendDestination = (request: SyncOrderRequest) =>
  request.table || (request.order_type === DELIVERY ? 'delivery' : 'takeaway')

const LOOK_FIRST_AFTER_MS = 4 * 60_000
/** After this a send is not repeated, and not kept on the tablet. */
export const REPEAT_LIMIT_MS = 12 * 60 * 60_000

/**
 * How an unclear send is settled. The server keeps the request_id for a day in its cache, which can be emptied.
 * - `repeat`: send the same request again
 * - `look`: show the saved order of the table first, then the captain decides
 * - `stop`: do not send it again
 */
export function pendingSendStep(
  pending: { user: string; at: number },
  opts: { isTakeaway: boolean; user?: string; now?: number }
): 'repeat' | 'look' | 'stop' {
  const age = (opts.now ?? Date.now()) - pending.at
  if (pending.user !== opts.user || age < -60_000 || age > REPEAT_LIMIT_MS) return 'stop'
  if (age <= LOOK_FIRST_AFTER_MS) return 'repeat'
  return opts.isTakeaway ? 'stop' : 'look'
}
