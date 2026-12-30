import type { CartEntry } from '../../hooks/useOrderingSession'
import type { MenuItem } from '../../lib/api'
import { formatMoney } from '../../lib/cartLine'
import { useI18n } from '../../i18n'

interface CartPageProps {
  cartItems: CartEntry[]
  cartCount: number
  cartTotal: number
  itemNotesEnabled?: boolean
  /** Portal currency shown next to amounts. */
  currency?: string | null
  onIncrement: (item: MenuItem, options?: { variant?: string; addons?: string[]; comment?: string }) => void
  onDecrement: (itemCode: string) => void
  onBack: () => void
  onCheckout: () => void
  className?: string
}

/**
 * Full-screen cart view — the Phase-2 alternative to CartPanel's always-on
 * side panel / MobileQRLayout's bottom sheet. Controlled component: all
 * cart state and navigation lives in useOrderingSession, this component
 * only renders it and forwards user actions via callbacks, mirroring
 * CartPanel's prop shape (`cartItems`/`cartCount`/`cartTotal`/
 * `onIncrement`/`onDecrement`) so layouts can swap between panel and
 * full-page presentation with minimal glue code.
 */
function CartPage({
  cartItems,
  cartCount,
  cartTotal,
  itemNotesEnabled = false,
  currency,
  onIncrement,
  onDecrement,
  onBack,
  onCheckout,
  className,
}: CartPageProps) {
  const { t, dir, locale } = useI18n()
  return (
    <div className={className ?? 'flex h-full flex-col'} dir={dir} lang={locale}>
      <header className="flex items-center gap-2 border-b p-4">
        <button
          onClick={onBack}
          className="rounded-md border px-3 py-2 text-sm font-medium"
          aria-label={t('cart.back')}
        >
          <span aria-hidden="true" className="inline-block rtl:rotate-180">←</span> {t('cart.back')}
        </button>
        <h1 className="flex-1 text-center text-lg font-semibold">{t('cart.title')}</h1>
        <span className="w-[92px]" aria-hidden="true" />
      </header>

      <div className="flex-1 overflow-y-auto p-4">
        {cartItems.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <p className="text-muted-foreground">{t('cart.empty')}</p>
            <button onClick={onBack} className="rounded-md border px-4 py-2 text-sm font-medium">
              {t('cart.browse')}
            </button>
          </div>
        ) : (
          <ul className="space-y-3 text-sm">
            {cartItems.map((entry) => (
              <li key={entry.key ?? entry.item.item} className="rounded-lg border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex flex-1 flex-col">
                    <span className="font-medium">{entry.item.item_name}</span>
                    {entry.optionNames && entry.optionNames.length > 0 && (
                      <span className="text-xs text-muted-foreground">{entry.optionNames.join(' · ')}</span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      <bdi>{formatMoney(entry.qty * (entry.unitPrice ?? entry.item.rate), currency)}</bdi>
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <button
                      onClick={() => onDecrement(entry.key ?? entry.item.item)}
                      className="h-10 w-10 rounded-full border text-base leading-none"
                      aria-label={t('cart.less', { item: entry.item.item_name })}
                    >
                      −
                    </button>
                    <span className="w-4 text-center">{entry.qty}</span>
                    <button
                      onClick={() => onIncrement(entry.item, { variant: entry.variant, addons: entry.addons, comment: entry.comment })}
                      className="h-10 w-10 rounded-full border text-base leading-none"
                      aria-label={t('cart.more', { item: entry.item.item_name })}
                    >
                      +
                    </button>
                  </span>
                </div>
                {itemNotesEnabled && entry.comment && (
                  <p className="mt-1 text-xs text-muted-foreground">{t('cart.note', { note: entry.comment })}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="border-t p-4">
        <div className="mb-3 flex items-center justify-between text-sm font-semibold">
          <span>
            {t('cart.count', { n: cartCount })}
          </span>
          <bdi>{formatMoney(cartTotal, currency)}</bdi>
        </div>
        <button
          onClick={onCheckout}
          disabled={cartCount === 0}
          className="w-full rounded-md bg-primary py-3 font-medium text-primary-foreground disabled:opacity-50"
        >
          {t('cart.checkout')}
        </button>
      </div>
    </div>
  )
}

export default CartPage
