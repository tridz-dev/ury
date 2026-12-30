/**
 * The order a page has sent and not yet had an answer for: its idempotency key
 * and what was sent. Both are kept (sessionStorage, so a reload keeps them
 * too) until the server says the order arrived.
 *
 * A changed cart is sent with the SAME key. The server accepts a key once, so
 * a slow first request that arrives after all cannot become a second order.
 */
export interface KeyedLine {
  item: string
  qty: number
  comment?: string | null
  variant?: string | null
  addons?: string[] | null
}

import { sha256Hex } from './sha256'

const PREFIX = 'ury_order_idem:'

export function cartSignature(lines: KeyedLine[]): string {
  return JSON.stringify(
    lines
      .map((l) => JSON.stringify([l.item, l.qty, l.comment ?? '', l.variant ?? '', l.addons ?? []]))
      .sort(),
  )
}

function newKey(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function store(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export interface PendingOrder {
  key: string
  /** Every different cart sent with the key, newest last. */
  sends: KeyedLine[][]
  /** Hash of the QR link the session was opened from. */
  link?: string
}

const memory = new Map<string, PendingOrder>()

const storeKey = (session: string) => PREFIX + sha256Hex(session)

export function loadPendingOrder(session: string): PendingOrder | null {
  const id = storeKey(session)
  const kept = memory.get(id)
  if (kept) return kept
  try {
    const raw = store()?.getItem(id)
    const parsed = raw ? (JSON.parse(raw) as PendingOrder) : null
    return parsed && typeof parsed.key === 'string' && Array.isArray(parsed.sends) && parsed.sends.length > 0 ? parsed : null
  } catch {
    return null
  }
}

/** True when the session has an unanswered order and was opened from this link. */
export function isPendingFromLink(session: string, link: string): boolean {
  return loadPendingOrder(session)?.link === sha256Hex(link)
}

/** Record that `lines` are about to be sent; returns the key to send them with. */
export function savePendingOrder(session: string, lines: KeyedLine[], link?: string | null): string {
  const id = storeKey(session)
  const current = loadPendingOrder(session)
  const sig = cartSignature(lines)
  const next: PendingOrder = {
    key: current?.key ?? newKey(),
    sends: [...(current?.sends ?? []).filter((sent) => cartSignature(sent) !== sig), lines],
    ...(link ? { link: sha256Hex(link) } : {}),
  }
  memory.set(id, next)
  try {
    store()?.setItem(id, JSON.stringify(next))
  } catch {
    // Memory copy still protects against a double tap.
  }
  return next.key
}

export function clearPendingOrder(session: string) {
  const id = storeKey(session)
  memory.delete(id)
  try {
    store()?.removeItem(id)
  } catch {
    // Nothing to clean up.
  }
}
