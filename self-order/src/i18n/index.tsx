import { createContext, useContext, type ReactNode } from 'react'
import { messages, type Locale, type MessageKey } from './messages'

export { messages }
export type { Locale, MessageKey }

const RTL_LOCALES: ReadonlySet<Locale> = new Set(['ar'])

export function dirFor(locale: Locale): 'rtl' | 'ltr' {
  return RTL_LOCALES.has(locale) ? 'rtl' : 'ltr'
}

/** Looks up a key, falls back to English, then to the key; fills `{name}` params. */
export function translate(locale: Locale, key: MessageKey, params?: Record<string, string | number>): string {
  const text = messages[locale]?.[key] ?? messages.en[key] ?? key
  if (!params) return text
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  )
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
