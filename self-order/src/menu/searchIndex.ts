import type { FlagshipItem } from './menuModel'
import { dishesOnly } from '../lib/cartLine'

/** Query words that mean "priced at or below N" (EN + AR), e.g. "under 20", "أقل من 20". */
const UNDER_PATTERN = /(?:under|below|less than|<|أقل من|تحت)\s*(\d+(?:[.,]\d+)?)/i

const ARABIC_DIACRITICS = /[ً-ٰٟـ]/g

/** Case, accent and Arabic-diacritic insensitive form for matching. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim()
}

export interface ParsedQuery {
  words: string[]
  maxPrice: number | null
}

export function parseQuery(raw: string): ParsedQuery {
  const match = raw.match(UNDER_PATTERN)
  const maxPrice = match ? Number(match[1].replace(',', '.')) : null
  const rest = match ? raw.replace(match[0], ' ') : raw
  const words = normalize(rest).split(/\s+/).filter(Boolean)
  return { words, maxPrice }
}

function haystack(item: FlagshipItem): string {
  return normalize([item.item_name, item.course_label ?? '', item.description ?? ''].join(' '))
}

/**
 * Dishes matching every word (prefix on the name ranks first), optionally
 * capped by price. Disabled dishes sort after orderable ones.
 */
export function searchMenu(menu: FlagshipItem[], raw: string): FlagshipItem[] {
  const { words, maxPrice } = parseQuery(raw)
  if (words.length === 0 && maxPrice === null) return []
  const scored: { item: FlagshipItem; score: number }[] = []
  for (const item of dishesOnly(menu)) {
    if (maxPrice !== null && item.rate > maxPrice) continue
    const text = haystack(item)
    if (!words.every((w) => text.includes(w))) continue
    const name = normalize(item.item_name)
    let score = 0
    if (words.length > 0 && name.startsWith(words[0])) score += 2
    if (words.some((w) => name.split(/\s+/).some((t) => t.startsWith(w)))) score += 1
    if (item.disabled) score -= 10
    scored.push({ item, score })
  }
  return scored.sort((a, b) => b.score - a.score || a.item.rate - b.item.rate).map((s) => s.item)
}
