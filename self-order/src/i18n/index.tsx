import { createContext, useContext, type ReactNode } from 'react'
import { messages, type Locale, type MessageKey } from './messages'

export { messages }
export type { Locale, MessageKey }

const RTL_LOCALES: ReadonlySet<Locale> = new Set(['ar'])

export function dirFor(locale: Locale): 'rtl' | 'ltr' {
  return RTL_LOCALES.has(locale) ? 'rtl' : 'ltr'
}

function closeAt(s: string, open: number): number {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    if (s[i] === '{') depth++
    if (s[i] === '}' && --depth === 0) return i
  }
  return -1
}

function pluralForms(body: string): Record<string, string> {
  const forms: Record<string, string> = {}
  let i = 0
  while (i < body.length) {
    const open = body.indexOf('{', i)
    if (open < 0) break
    const end = closeAt(body, open)
    if (end < 0) break
    forms[body.slice(i, open).trim()] = body.slice(open + 1, end)
    i = end + 1
  }
  return forms
}

/** Fills `{name}` params and resolves `{n, plural, one{..} other{..}}` with the locale's CLDR categories. */
export function format(locale: Locale, text: string, params: Record<string, string | number> = {}): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] !== '{') {
      out += text[i++]
      continue
    }
    const end = closeAt(text, i)
    if (end < 0) return out + text.slice(i)
    const inner = text.slice(i + 1, end)
    const comma = inner.indexOf(',')
    if (comma > 0 && inner.slice(comma + 1).trimStart().startsWith('plural')) {
      const n = Number(params[inner.slice(0, comma).trim()] ?? 0)
      const forms = pluralForms(inner.slice(inner.indexOf(',', comma + 1) + 1))
      const form = forms[new Intl.PluralRules(locale).select(n)] ?? forms.other ?? ''
      out += format(locale, form, params)
    } else {
      const name = inner.trim()
      out += name in params ? String(params[name]) : `{${inner}}`
    }
    i = end + 1
  }
  return out
}

/** Looks up a key, falls back to English, then to the key; fills `{name}` params and plurals. */
export function translate(locale: Locale, key: MessageKey, params?: Record<string, string | number>): string {
  const text = messages[locale]?.[key] ?? messages.en[key] ?? key
  if (!params) return text
  return format(locale, text, params)
}

interface I18nValue {
  locale: Locale
  dir: 'rtl' | 'ltr'
  t: (key: MessageKey, params?: Record<string, string | number>) => string
}

const I18nContext = createContext<I18nValue>({
  locale: 'en',
  dir: 'ltr',
  t: (key, params) => translate('en', key, params),
})

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const value: I18nValue = {
    locale,
    dir: dirFor(locale),
    t: (key, params) => translate(locale, key, params),
  }
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nValue {
  return useContext(I18nContext)
}
