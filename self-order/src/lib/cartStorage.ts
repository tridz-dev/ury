import type { MenuItem } from './api'
import { sha256Hex } from './sha256'
import { lineKey } from './cartLine'
import type { KeyedLine } from './idempotency'

/** One persisted cart line. Rates are never trusted from storage. */
export interface StoredCartLine {
  item: string
  qty: number
  comment?: string
  variant?: string
  addons?: string[]
}

const PREFIX = 'ury_order_cart:'

/**
 * Storage key suffix for a session: a hash of the token, so the raw session token
 * (the customer's only credential) is never written to localStorage.
 */
export function sessionStorageKey(session: string): string {
  return sha256Hex(session)
}

function storage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function loadCartLines(session: string): StoredCartLine[] {
  try {
    const raw = storage()?.getItem(PREFIX + sessionStorageKey(session))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (l): l is StoredCartLine =>
        !!l && typeof l.item === 'string' && typeof l.qty === 'number' && l.qty > 0,
    )
  } catch {
    return []
  }
}

export function saveCartLines(session: string, lines: StoredCartLine[]) {
  try {
    const s = storage()
    if (!s) return
    if (lines.length === 0) s.removeItem(PREFIX + sessionStorageKey(session))
    else s.setItem(PREFIX + sessionStorageKey(session), JSON.stringify(lines))
  } catch {
    // Storage full or blocked: the cart simply is not persisted.
  }
}

export function clearCartLines(session: string) {
  saveCartLines(session, [])
}

/**
 * Rebuild cart entries from stored lines against the current menu: items that
 * left the menu are dropped and rates come from the menu, not from storage.
 */
export function restoreCart(lines: StoredCartLine[], menu: MenuItem[]) {
  const byCode = new Map(menu.map((m) => [m.item, m]))
  const cart: Record<
    string,
    { item: MenuItem; qty: number; comment?: string; variant?: string; addons?: string[] }
  > = {}
  for (const line of lines) {
    const item = byCode.get(line.item)
    if (!item) continue
    const key = lineKey(line.item, line.variant, line.addons)
    const existing = cart[key]
    cart[key] = { item, qty: (existing?.qty ?? 0) + line.qty, comment: line.comment, variant: line.variant, addons: line.addons }
  }
  return cart
}

/** `cart` less the lines that are already ordered. */
export function withoutLines<T extends { item: MenuItem; qty: number; variant?: string; addons?: string[] }>(
  cart: Record<string, T>,
  ordered: KeyedLine[],
): Record<string, T> {
  const left = { ...cart }
  for (const line of ordered) {
    const key = lineKey(line.item, line.variant ?? undefined, line.addons ?? undefined)
    if (!left[key]) continue
    const qty = left[key].qty - line.qty
    if (qty > 0) left[key] = { ...left[key], qty }
    else delete left[key]
  }
  return left
}

/** Name, phone and address typed at checkout, kept for the next order. */
export interface CustomerDetails {
  name: string
  phone: string
  address: string
  area: string
}

const DETAILS_KEY = 'ury_order_customer'

export function loadCustomerDetails(): Partial<CustomerDetails> {
  try {
    const raw = storage()?.getItem(DETAILS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? (parsed as Partial<CustomerDetails>) : {}
  } catch {
    return {}
  }
}

export function saveCustomerDetails(details: CustomerDetails) {
  try {
    storage()?.setItem(DETAILS_KEY, JSON.stringify(details))
  } catch {
    // Not persisted; the form is simply empty next time.
  }
}

/**
 * What the order call reported beyond the items (charges, their total, the
 * minimum). The status page is a full page load whose order read does not
 * carry them, so the values the server gave are kept for the same invoice.
 */
export interface OrderExtras {
  invoice: string
  charges?: { description: string; amount: number }[]
  charges_total?: number
  min_total?: number | null
  /** Order total when it was paid online; any other total means more is due. */
  paid_total?: number
  /** When that was (ms). An answer from the server asked for later counts instead. */
  paid_at?: number
}

const EXTRAS_PREFIX = 'ury_order_extras:'

export function saveOrderExtras(session: string, extras: OrderExtras) {
  try {
    storage()?.setItem(EXTRAS_PREFIX + sessionStorageKey(session), JSON.stringify(extras))
  } catch {
    // Not persisted; the status page simply omits the fee row after a reload.
  }
}

export function loadOrderExtras(session: string, invoice: string | null): OrderExtras | null {
  try {
    const raw = storage()?.getItem(EXTRAS_PREFIX + sessionStorageKey(session))
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (!parsed || typeof parsed !== 'object') return null
    const extras = parsed as OrderExtras
    return invoice && extras.invoice === invoice ? extras : null
  } catch {
    return null
  }
}
