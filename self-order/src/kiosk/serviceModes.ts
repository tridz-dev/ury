import type { Locale } from '../i18n'

export type KioskServiceMode = 'COUNTER' | 'PICKUP'

/** One row of `modes.list` (contract v1); only `code` and `enabled` matter to the kiosk. */
export interface KioskModeRow {
  code: string
  enabled: boolean
}

export interface KioskModeFields {
  table_tent?: string
  location?: 'IN_STORE'
  timing?: 'ASAP'
}

const KIOSK_MODES: KioskServiceMode[] = ['COUNTER', 'PICKUP']

/**
 * In-store context: Dining has only COUNTER (no table proof), Takeaway only PICKUP
 * (no delivery in store). Without a modes list both are offered.
 */
export function kioskChoices(modes?: KioskModeRow[] | null): KioskServiceMode[] {
  if (!modes) return KIOSK_MODES
  const enabled = new Set(modes.filter((m) => m.enabled).map((m) => m.code))
  return KIOSK_MODES.filter((code) => enabled.has(code))
}

/** Eat here -> COUNTER (+ tent); Take away -> PICKUP, in store, as soon as possible. */
export function kioskModeFields(mode: KioskServiceMode, tent: string | null): KioskModeFields {
  if (mode === 'COUNTER') return tent ? { table_tent: tent } : {}
  return { location: 'IN_STORE', timing: 'ASAP' }
}

const en = {
  unavailable: 'Ordering is not available on this kiosk right now',
  tent_required: 'Take a numbered tent from the stand to continue',
  number_title: 'Your order number',
  collection_code: 'Collection code',
  number_counter: 'We will bring your order to your table',
  number_counter_collect: 'Watch the screen and collect at the counter',
  number_pickup: 'Watch the screen and collect at the pickup counter',
  tent_line: 'Table tent {tent}',
  done: 'Done',
}

type KioskMessageKey = keyof typeof en

const ar: Record<KioskMessageKey, string> = {
  unavailable: 'الطلب غير متاح على هذا الجهاز حالياً',
  tent_required: 'خذ رقماً من الحامل للمتابعة',
  number_title: 'رقم طلبك',
  collection_code: 'رمز الاستلام',
  number_counter: 'سنحضر طلبك إلى طاولتك',
  number_counter_collect: 'تابع الشاشة واستلم من الكاونتر',
  number_pickup: 'تابع الشاشة واستلم من كاونتر الاستلام',
  tent_line: 'رقم الطاولة {tent}',
  done: 'تم',
}

const kioskMessages: Record<Locale, Record<KioskMessageKey, string>> = { en, ar }

export function kioskText(locale: Locale, key: KioskMessageKey, params: Record<string, string> = {}): string {
  return kioskMessages[locale][key].replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '')
}
