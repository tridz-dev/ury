import type { Locale } from '../../i18n'

const FSI = '⁨'
const PDI = '⁩'

/** Wraps text in a first-strong bidi isolate so it never reorders its neighbours. */
export function isolate(text: string | number): string {
  return `${FSI}${text}${PDI}`
}

const AR_CURRENCY: Record<string, string> = { AED: 'د.إ', SAR: 'ر.س', QAR: 'ر.ق', KWD: 'د.ك', BHD: 'د.ب', OMR: 'ر.ع' }

/**
 * Price with Western digits in both languages (D3 B4), bidi isolated:
 * "AED 42" in English, "42 د.إ" in Arabic. No currency gives the bare number.
 */
export function fsPrice(amount: number, locale: Locale, currency?: string | null): string {
  const n = Math.round(amount * 100) / 100
  const num = Number.isInteger(n) ? String(n) : n.toFixed(2)
  if (!currency) return isolate(num)
  if (locale === 'ar') return isolate(`${num} ${AR_CURRENCY[currency.toUpperCase()] ?? currency}`)
  return isolate(`${currency} ${num}`)
}

/** "+36 pts" / "+36 نقطة", isolated. */
export function fsPoints(points: number, locale: Locale): string {
  return isolate(locale === 'ar' ? `+${points} نقطة` : `+${points} pts`)
}
