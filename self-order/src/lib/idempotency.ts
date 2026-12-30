/**
 * Idempotency key per checkout attempt. The key is reused while the cart is
 * unchanged (retry after a timeout, double tap) and replaced when the cart
 * changes or after the order went through. It is kept in sessionStorage so a
 * page reload during a slow request retries with the same key.
 *
 * The signature covers exactly what the server fingerprints with the key
 * (item, options, qty, comment), so a reused key never meets different items.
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

const memory = new Map<string, { sig: string; key: string }>()

export function getIdempotencyKey(session: string, lines: KeyedLine[]): string {
  const sig = cartSignature(lines)
  const id = PREFIX + sha256Hex(session)
  let current = memory.get(id)
  if (!current) {
    try {
      const raw = store()?.getItem(id)
      if (raw) current = JSON.parse(raw)
    } catch {
      current = undefined
    }
  }
  if (current && current.sig === sig && typeof current.key === 'string') {
    memory.set(id, current)
    return current.key
  }
  const next = { sig, key: newKey() }
  memory.set(id, next)
  try {
    store()?.setItem(id, JSON.stringify(next))
  } catch {
    // Memory copy still protects against a double tap.
  }
  return next.key
}

export function clearIdempotencyKey(session: string) {
  const id = PREFIX + sha256Hex(session)
  memory.delete(id)
  try {
    store()?.removeItem(id)
  } catch {
    // Nothing to clean up.
  }
}
