import type { MenuItem } from './api'
import type { ReorderPayload } from './accountTypes'

export interface ReorderEntry {
  item: MenuItem
  qty: number
  comment?: string
}

export interface ReorderResult {
  /** Cart entries keyed by item code, ready to replace the cart. */
  cart: Record<string, ReorderEntry>
  /** Lines put in the cart (quantities summed). */
  added: number
  /** Names the server reported plus lines the current menu no longer offers. */
  unavailable: string[]
}

/**
 * Build a cart from the server's reorder payload against the menu on this page.
 * Rates come from the menu; a line the menu does not have is reported, not guessed.
 */
export function buildReorder(payload: ReorderPayload, menu: MenuItem[]): ReorderResult {
  const byCode = new Map(menu.map((m) => [m.item, m]))
  const cart: Record<string, ReorderEntry> = {}
  const unavailable = [...(payload.unavailable ?? [])]
  let added = 0
  for (const line of payload.items ?? []) {
    const item = byCode.get(line.item)
    const qty = Number(line.qty)
    if (!item || item.disabled) {
      unavailable.push(line.item_name || line.item)
      continue
    }
    if (!(qty > 0)) continue
    const existing = cart[line.item]
    cart[line.item] = {
      item,
      qty: (existing?.qty ?? 0) + qty,
      ...(line.comment ? { comment: line.comment } : {}),
    }
    added += qty
  }
  return { cart, added, unavailable: Array.from(new Set(unavailable)) }
}
