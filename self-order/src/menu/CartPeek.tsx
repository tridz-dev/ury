import type { CartEntry } from '../hooks/useOrderingSession'
import { formatMoney } from '../lib/cartLine'
import { useI18n } from '../i18n'
import Sheet from './Sheet'

export interface CartPeekProps {
  lines: CartEntry[]
  total: number
  currency?: string | null
  /** The server says nothing is added to these prices. */
  priceFinal?: boolean
  onIncrement: (line: CartEntry) => void
  onDecrement: (line: CartEntry) => void
  onViewCart: () => void
  onClose: () => void
}

/** Quick look at the cart without leaving the menu; the full cart owns checkout. */
export default function CartPeek({ lines, total, currency, priceFinal, onIncrement, onDecrement, onViewCart, onClose }: CartPeekProps) {
  const { t } = useI18n()
  return (
    <Sheet label={t('web.menu.cartPeek')} onClose={onClose}>
      <div className="space-y-4 px-5 pb-5">
        <h2 className="text-xl font-semibold">{t('web.menu.cartPeek')}</h2>
        {lines.length === 0 ? (
          <div className="py-6 text-center">
            <p className="font-medium">{t('ordering.empty.cartTitle')}</p>
            <p className="text-sm text-muted-foreground">{t('ordering.empty.cartHint')}</p>
          </div>
        ) : (
          <ul className="divide-y">
            {lines.map((line) => (
              <li key={line.key} className="flex items-center gap-3 py-3" data-testid={`peek-line-${line.key}`}>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{line.item.item_name}</p>
                  {line.optionNames && line.optionNames.length > 0 && (
                    <p className="truncate text-xs text-muted-foreground">{line.optionNames.join(' · ')}</p>
                  )}
                </div>
                <div className="flex items-center rounded-lg border">
                  <button type="button" className="h-10 w-10" aria-label={t('web.menu.qtyDown')} onClick={() => onDecrement(line)}>
                    −
                  </button>
                  <span className="hp-num w-6 text-center text-sm font-semibold">{line.qty}</span>
                  <button type="button" className="h-10 w-10" aria-label={t('web.menu.qtyUp')} onClick={() => onIncrement(line)}>
                    +
                  </button>
                </div>
                <span className="hp-num w-20 text-end text-sm">
                  {formatMoney(line.qty * (line.unitPrice ?? line.item.rate), currency)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {lines.length > 0 && priceFinal && (
          <p className="text-sm text-muted-foreground">{t('ordering.cart.priceFinal')}</p>
        )}
        {lines.length > 0 && (
          <button
            type="button"
            onClick={onViewCart}
            className="hp-press hp-num w-full rounded-xl bg-primary py-4 text-base font-semibold text-primary-foreground"
          >
            {t('web.menu.viewCart', { total: formatMoney(total, currency) })}
          </button>
        )}
      </div>
    </Sheet>
  )
}
