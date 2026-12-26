import type { MenuItem } from './api'

export interface LineSelection {
  item: MenuItem
  variant?: string
  addons?: string[]
}

export interface LinePricing {
  /** Price of one unit: the variant replaces the item, add-ons are added on top. */
  unitPrice: number
  /** Short names of the chosen variant and add-ons, for the cart and checkout. */
  optionNames: string[]
}

/**
 * Cart key of a line: the item, its variant and its add-ons (order-free), so
 * the same dish with different options stays on separate lines. A line with
 * no options is keyed by the item code alone.
 */
export function lineKey(itemCode: string, variant?: string | null, addons?: string[] | null): string {
  const parts = [itemCode]
  if (variant) parts.push(`v:${variant}`)
  if (addons && addons.length > 0) parts.push(`a:${[...addons].sort().join(',')}`)
  return parts.join('|')
}

/** Menu items to show as dishes: options of another item (variants, add-ons) are left out. */
export function dishesOnly<T extends { option_only?: number }>(menu: T[]): T[] {
  return menu.filter((m) => !m.option_only)
}

/** "Chicken Dum Biryani (Half)" under "Chicken Dum Biryani" reads as "Half". */
export function shortOptionName(parentName: string, optionName: string): string {
  const prefix = `${parentName} (`
  if (optionName.startsWith(prefix) && optionName.endsWith(')')) {
    return optionName.slice(prefix.length, -1)
  }
  return optionName
}

/**
 * Mirrors how the server prices a line (see add_customer_items): the variant
 * replaces the item and each add-on is its own line at the same quantity.
 * Rates come from the menu; an option missing from it falls back to the base rate.
 */
export function priceLine(line: LineSelection, menu: MenuItem[]): LinePricing {
  const byCode = new Map(menu.map((m) => [m.item, m]))
  const variant = line.variant ? byCode.get(line.variant) : undefined
  const addons = (line.addons ?? []).map((code) => byCode.get(code))
  const unitPrice =
    (variant ? variant.rate : line.item.rate) + addons.reduce((sum, a) => sum + (a?.rate ?? 0), 0)
  const optionNames: string[] = []
  if (line.variant) optionNames.push(shortOptionName(line.item.item_name, variant?.item_name ?? line.variant))
  ;(line.addons ?? []).forEach((code, i) => optionNames.push(addons[i]?.item_name ?? code))
  return { unitPrice, optionNames }
}

/** Amount with the portal currency, e.g. "36 AED"; the bare number without one. */
export function formatMoney(amount: number, currency?: string | null): string {
  const n = Math.round(amount * 100) / 100
  return currency ? `${n} ${currency}` : String(n)
}
