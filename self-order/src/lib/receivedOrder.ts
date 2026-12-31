import { findSentOrder, getStoredContext, type CustomerOrder, type OrderingContext } from './api'
import { clearPendingOrder, loadPendingOrder, type KeyedLine } from './idempotency'
import { statusOf } from './orderErrors'

/** The unanswered order of this session, if the server has it: the order and the lines it was sent with. */
export async function findReceived(
  session: string,
  closeIfMissing = false,
): Promise<{ order: CustomerOrder; lines: KeyedLine[] } | null> {
  const pending = loadPendingOrder(session)
  if (!pending) return null
  const sends = [...pending.sends].reverse()
  for (const [i, lines] of sends.entries()) {
    const { received, ...order } = await findSentOrder(session, pending.key, lines, closeIfMissing)
    if (received === 'same' || (received === 'different' && i === sends.length - 1)) return { order, lines }
    if (!received) return null
  }
  return null
}

/**
 * The stored session of one of these sources when its unanswered order did
 * arrive. When it did not, the server closes the session, so the order cannot
 * land there later, and null is returned: the caller opens a new one. Throws when the server cannot be asked: opening a
 * new session then would hide an order that may exist.
 */
export async function sessionWithReceivedOrder(sources: string[]): Promise<OrderingContext | null> {
  const stored = getStoredContext()
  if (!stored || !sources.includes(stored.source) || !loadPendingOrder(stored.session)) return null
  try {
    const received = await findReceived(stored.session, true)
    if (received && !received.order.session_expired) return stored
  } catch (err) {
    if (statusOf(err) !== 403) throw err // 403: that session has ended
  }
  clearPendingOrder(stored.session)
  return null
}
