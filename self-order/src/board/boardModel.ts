/**
 * Customer-facing counter/collection board model (T-SM5).
 *
 * The board shows COUNTER and PICKUP (sm.collect.v1) orders by order number only,
 * never the collection code. States come from the SM03 state machine:
 * preparing -> ready -> called -> collected | no_show.
 * A called order is re-called at 3 and 6 minutes; after that it moves to the
 * "Ask at counter" list.
 */

export type BoardOrderState =
  | 'received'
  | 'preparing'
  | 'ready'
  | 'called'
  | 'collected'
  | 'no_show'
  | 'cancelled'
  | 'rejected'

export interface BoardOrder {
  orderNumber: string
  state: BoardOrderState
  /** Epoch ms when the order was first called (ready). */
  calledAt?: number | null
}

export const RECALL_AFTER_MS = [3 * 60_000, 6 * 60_000] as const
export const ASK_AT_COUNTER_AFTER_MS = 9 * 60_000

export interface BoardView {
  preparing: string[]
  ready: string[]
  askAtCounter: string[]
}

/** Number of calls (1 = first call, 2 and 3 = re-calls) due at `now`. */
export function callsDue(calledAt: number, now: number): number {
  const elapsed = Math.max(0, now - calledAt)
  return 1 + RECALL_AFTER_MS.filter((t) => elapsed >= t).length
}

function compareNumbers(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true })
}

export function buildBoard(orders: BoardOrder[], now: number): BoardView {
  const view: BoardView = { preparing: [], ready: [], askAtCounter: [] }
  for (const o of orders) {
    if (!o.orderNumber) continue
    if (o.state === 'received' || o.state === 'preparing') {
      view.preparing.push(o.orderNumber)
    } else if (o.state === 'ready' || o.state === 'called') {
      const since = o.calledAt ?? now
      if (now - since >= ASK_AT_COUNTER_AFTER_MS) view.askAtCounter.push(o.orderNumber)
      else view.ready.push(o.orderNumber)
    }
  }
  view.preparing.sort(compareNumbers)
  view.ready.sort(compareNumbers)
  view.askAtCounter.sort(compareNumbers)
  return view
}

/**
 * Tracks which calls were already announced so each call (first + 2 re-calls)
 * sounds exactly once. Returns the order numbers to announce now.
 */
export class CallTracker {
  private announced = new Map<string, number>()

  due(orders: BoardOrder[], now: number): string[] {
    const out: string[] = []
    const live = new Set<string>()
    for (const o of orders) {
      if (o.state !== 'ready' && o.state !== 'called') continue
      live.add(o.orderNumber)
      const calledAt = o.calledAt ?? now
      if (now - calledAt >= ASK_AT_COUNTER_AFTER_MS) continue
      const due = callsDue(calledAt, now)
      if ((this.announced.get(o.orderNumber) ?? 0) < due) {
        this.announced.set(o.orderNumber, due)
        out.push(o.orderNumber)
      }
    }
    for (const n of [...this.announced.keys()]) if (!live.has(n)) this.announced.delete(n)
    return out.sort(compareNumbers)
  }
}
