import { useEffect, useRef } from 'react'
import { I18nProvider, dirFor, type Locale } from '../i18n'
import { kioskText, type KioskServiceMode } from './serviceModes'

export interface KioskNumberScreenProps {
  /** Branch-daily, channel-prefixed number, e.g. `K12`. */
  orderNo: string
  /** 4-digit collection code when the profile turns it on (SM-9). */
  collectionCode?: string | null
  serviceMode: KioskServiceMode
  tableTent?: string | null
  locale?: Locale
  onDone: () => void
  /** Returns to the welcome screen on its own after this long. */
  returnAfterMs?: number
}

/** Last kiosk screen: the order number the counter board and KOT show. */
export function KioskNumberScreen({
  orderNo,
  collectionCode,
  serviceMode,
  tableTent,
  locale = 'en',
  onDone,
  returnAfterMs = 20000,
}: KioskNumberScreenProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const done = useRef(onDone)
  done.current = onDone

  useEffect(() => {
    headingRef.current?.focus()
    const timer = setTimeout(() => done.current(), returnAfterMs)
    return () => clearTimeout(timer)
  }, [returnAfterMs])

  const text = (key: Parameters<typeof kioskText>[1], params?: Record<string, string>) => kioskText(locale, key, params)
  const instruction =
    serviceMode === 'PICKUP' ? text('number_pickup') : tableTent ? text('number_counter') : text('number_counter_collect')

  return (
    <I18nProvider locale={locale}>
      <section
        dir={dirFor(locale)}
        lang={locale}
        aria-labelledby="kiosk-number-title"
        className="min-h-screen flex flex-col items-center justify-center gap-6 p-6 text-center"
      >
        <h1 id="kiosk-number-title" ref={headingRef} tabIndex={-1} className="text-3xl font-semibold">
          {text('number_title')}
        </h1>
        <p role="status" dir="ltr" className="text-8xl font-bold" data-testid="kiosk-order-no">
          {orderNo}
        </p>
        {collectionCode && (
          <p>
            {text('collection_code')}: <span dir="ltr" className="font-mono text-2xl">{collectionCode}</span>
          </p>
        )}
        {serviceMode === 'COUNTER' && tableTent && <p>{text('tent_line', { tent: tableTent })}</p>}
        <p>{instruction}</p>
        <button
          type="button"
          onClick={onDone}
          className="min-h-16 min-w-48 rounded-xl px-6 py-4 text-xl font-medium bg-black text-white"
        >
          {text('done')}
        </button>
      </section>
    </I18nProvider>
  )
}
