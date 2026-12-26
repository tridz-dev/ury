import type { MenuItem } from '../lib/api'
import { dishesOnly } from '../lib/cartLine'
import type { MessageKey } from '../i18n'

/**
 * Optional merchandising facts the glue menu (ordering.v1.1) adds per item.
 * Every field is optional: the web menu renders honestly with none of them.
 */
export interface MenuItemFacts {
  description?: string | null
  /** Real orders of this item at this branch in the last 7 days (server counted). */
  orders_7d?: number | null
  is_new?: number | boolean | null
  prep_minutes?: number | null
  /** Share of members who ordered it again within 60 days; the server omits it for small samples. */
  repeat_rate_60d?: number | null
  repeat_sample?: number | null
}

export type FlagshipItem = MenuItem & MenuItemFacts

export interface Rail {
  id: 'popular' | 'chef' | 'new'
  titleKey: MessageKey
  items: FlagshipItem[]
}

export interface Section {
  course: string
  label: string
  items: FlagshipItem[]
}

/** Menu thresholds and sizes: one place, no literals in components. */
export const MENU_CONFIG = {
  railMax: 10,
  /** A popular rail needs at least this many items with real counts. */
  popularMinItems: 3,
  /** An item counts as popular only with at least this many real orders in 7 days. */
  popularMinOrders: 5,
  /** Above this count the social line rounds down to a "N+" figure. */
  socialRoundFrom: 50,
  socialRoundStep: 10,
  /** Distinct members needed before a repeat rate is stated. */
  repeatMinSample: 30,
  uncategorised: '__other__',
} as const

const orderable = (m: FlagshipItem) => !m.disabled

/** Dishes (not options) grouped by course, in menu order. */
export function buildSections(menu: FlagshipItem[], otherLabel: string): Section[] {
  const byCourse = new Map<string, Section>()
  for (const item of dishesOnly(menu)) {
    const course = item.course || MENU_CONFIG.uncategorised
    let section = byCourse.get(course)
    if (!section) {
      section = { course, label: item.course_label || item.course || otherLabel, items: [] }
      byCourse.set(course, section)
    }
    section.items.push(item)
  }
  return [...byCourse.values()]
}

/**
 * Rails above the sections. Popular is built only from real server counts
 * (never guessed); chef's picks from `special_dish`; new from `is_new`.
 * A rail with too few items is left out rather than padded.
 */
export function buildRails(menu: FlagshipItem[]): Rail[] {
  const dishes = dishesOnly(menu).filter(orderable)
  const rails: Rail[] = []
  const counted = dishes
    .filter((m) => (m.orders_7d ?? 0) >= MENU_CONFIG.popularMinOrders)
    .sort((a, b) => (b.orders_7d ?? 0) - (a.orders_7d ?? 0))
  if (counted.length >= MENU_CONFIG.popularMinItems) {
    rails.push({ id: 'popular', titleKey: 'ordering.rail.popularWeek', items: counted.slice(0, MENU_CONFIG.railMax) })
  }
  const chef = dishes.filter((m) => !!m.special_dish)
  if (chef.length > 0) rails.push({ id: 'chef', titleKey: 'ordering.rail.chefPicks', items: chef.slice(0, MENU_CONFIG.railMax) })
  const fresh = dishes.filter((m) => !!m.is_new)
  if (fresh.length > 0) rails.push({ id: 'new', titleKey: 'ordering.rail.new', items: fresh.slice(0, MENU_CONFIG.railMax) })
  return rails
}

/** Honest social line from a real count, or null when there is nothing true to say. */
export function socialLine(item: FlagshipItem): { key: MessageKey; count: number } | null {
  const n = item.orders_7d ?? 0
  if (n < MENU_CONFIG.popularMinOrders) return null
  if (n >= MENU_CONFIG.socialRoundFrom) {
    return { key: 'ordering.social.orderedWeekPlus', count: Math.floor(n / MENU_CONFIG.socialRoundStep) * MENU_CONFIG.socialRoundStep }
  }
  return { key: 'ordering.social.orderedWeek', count: n }
}

/** "{n} in 100 ordered it again", or null below the honest sample. */
export function repeatIn100(item: FlagshipItem): number | null {
  if ((item.repeat_sample ?? 0) < MENU_CONFIG.repeatMinSample) return null
  return Math.round((item.repeat_rate_60d ?? 0) * 100) || null
}

/** Quantity of an item across all its cart lines. */
export function qtyOf(cart: Record<string, { item: MenuItem; qty: number }>, itemCode: string): number {
  let n = 0
  for (const line of Object.values(cart)) if (line.item.item === itemCode) n += line.qty
  return n
}
