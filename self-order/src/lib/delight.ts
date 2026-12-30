/**
 * Micro-moment logic for the menu (FLAGSHIP_D3 section B3). Pure functions: they pick a
 * catalogue key; `t()` writes the words. Mirrors ordering/lib/menu/delight.dart and shares its
 * rules. Ramadan and Eid come from brand config, never from a date list in code.
 */
import type { MessageKey } from '../i18n'

export interface DelightCalendar {
  /** Calendar days (YYYY-MM-DD, local) that are Eid. */
  eidDays?: string[]
  ramadanDays?: string[]
  /** Local sunset time for today. */
  maghrib?: Date
}

export interface GreetingInput {
  now: Date
  firstVisit?: boolean
  /** Milliseconds since the last open. */
  sinceLastOpenMs?: number
  hasUsual?: boolean
  calendar?: DelightCalendar
}

export interface Greeting {
  key: MessageKey
  needsName: boolean
}

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

const g = (key: string, needsName = true): Greeting => ({ key: key as MessageKey, needsName })

export function greeting({ now, firstVisit, sinceLastOpenMs, hasUsual, calendar = {} }: GreetingInput): Greeting {
  if (firstVisit) return g('delight.greet.firstVisit', false)
  const today = ymd(now)
  const { maghrib } = calendar
  if (calendar.ramadanDays?.includes(today) && maghrib) {
    const until = maghrib.getTime() - now.getTime()
    if (until >= 0 && until <= HOUR_MS) return g('delight.greet.ramadanIftar', false)
  }
  if (calendar.eidDays?.includes(today)) return g('delight.greet.eid')
  if (hasUsual && sinceLastOpenMs !== undefined && sinceLastOpenMs >= 14 * DAY_MS) return g('delight.greet.welcomeBack')
  const h = now.getHours()
  if (now.getDay() === 5 && h < 13) return g('delight.greet.friday')
  if (h >= 5 && h < 12) return g('delight.greet.morning')
  if (h >= 12 && h < 17) return g('delight.greet.afternoon')
  if (h >= 17 && h < 22) return g('delight.greet.evening')
  return g('delight.greet.late')
}

export const LOADING_KEYS = ['delight.loading.1', 'delight.loading.2', 'delight.loading.3', 'delight.loading.4'] as MessageKey[]
export const THANKS_KEYS = ['delight.thanks.1', 'delight.thanks.2', 'delight.thanks.3'] as MessageKey[]

/** Next key that is not `previous`; deterministic for a seed so a rerender never flickers. */
export function rotate(keys: MessageKey[], previous?: MessageKey, seed = 0): MessageKey {
  if (keys.length === 1) return keys[0]
  const pool = keys.filter((k) => k !== previous)
  return pool[Math.abs(seed) % pool.length]
}

/** Suppressed while an error shows, and, when the moment animates, under reduced motion. */
export function momentAllowed(o: { reduceMotion: boolean; errorOnScreen: boolean; animated?: boolean }): boolean {
  return !o.errorOnScreen && !(o.reduceMotion && (o.animated ?? true))
}

export const isMilestone = (orders: number) => orders === 10 || orders === 25 || orders === 50
