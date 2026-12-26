import type { MenuItem } from '../lib/api'
import type { FlagshipItem } from './menuModel'

interface FactsItem {
  item_code: string
  description?: string | null
  description_i18n?: Record<string, string>
  facts?: { prep_min?: number }
  merch?: {
    orders_7d?: number
    is_new?: boolean
    repeat_rate_60d?: number
    repeat_sample?: number
  }
}

/** ordering.v1.1 `menu.get`, only the parts the web menu shows. */
export interface MenuFacts {
  items: FactsItem[]
  /** True only when nothing (tax, service, packaging, delivery) is added to menu prices. */
  price_final?: boolean
}

const METHOD_NAME = /^[A-Za-z0-9_.]+$/

/** Facts for this session's menu, or null: they decorate the menu and must never block or break it. */
export async function fetchMenuFacts(
  method: string,
  session: string,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): Promise<MenuFacts | null> {
  if (!METHOD_NAME.test(method)) return null
  try {
    const response = await fetchImpl(`/api/method/${method}`, { headers: { 'X-Ury-Session': session } })
    if (!response.ok) return null
    const message = (await response.json())?.message
    return Array.isArray(message?.items) ? (message as MenuFacts) : null
  } catch {
    return null
  }
}

/** URY's menu with the facts added. Price, availability and order stay URY's; `descriptions` is the profile's setting. */
export function mergeMenuFacts(menu: MenuItem[], facts: MenuFacts | null, locale: string, descriptions = true): FlagshipItem[] {
  if (!facts) return menu
  const byCode = new Map(facts.items.map((f) => [f.item_code, f]))
  return menu.map((item) => {
    const f = byCode.get(item.item)
    if (!f) return item
    return {
      ...item,
      description: descriptions ? (f.description_i18n?.[locale] ?? f.description) : undefined,
      prep_minutes: f.facts?.prep_min,
      orders_7d: f.merch?.orders_7d,
      is_new: f.merch?.is_new,
      repeat_rate_60d: f.merch?.repeat_rate_60d,
      repeat_sample: f.merch?.repeat_sample,
    }
  })
}
