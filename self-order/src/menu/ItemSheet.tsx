import { useState } from 'react'
import ResponsiveImg from '../layouts/shared/ResponsiveImg'
import { IMAGE_CONFIG } from '../lib/imageConfig'
import { formatMoney } from '../lib/cartLine'
import { useI18n } from '../i18n'
import Sheet from './Sheet'
import { repeatIn100, socialLine, type FlagshipItem } from './menuModel'

export interface ItemSheetProps {
  item: FlagshipItem
  currency?: string | null
  showImage: boolean
  /** Dishes with variants or add-ons hand over to the full detail screen. */
  canCustomise: boolean
  onAdd: (item: FlagshipItem, qty: number) => void
  onCustomise: (item: FlagshipItem) => void
  onClose: () => void
}

/** Item sheet: photo, story, honest social line, quantity and one clear add. */
export default function ItemSheet({ item, currency, showImage, canCustomise, onAdd, onCustomise, onClose }: ItemSheetProps) {
  const { t } = useI18n()
  const [qty, setQty] = useState(1)
  const soldOut = !!item.disabled
  const social = socialLine(item)
  const repeat = repeatIn100(item)
  return (
    <Sheet label={item.item_name} onClose={onClose}>
      {showImage && item.item_image && (
        <div className="aspect-[4/3] w-full overflow-hidden bg-muted">
          <ResponsiveImg
            src={item.item_image}
            variants={item.item_image_variants}
            alt={item.item_name}
            width={IMAGE_CONFIG.heroWidth}
            height={IMAGE_CONFIG.heroHeight}
            sizes={IMAGE_CONFIG.heroSizes}
            priority
            className="h-full w-full object-cover"
          />
        </div>
      )}
      <div className="space-y-3 p-5">
        <h2 className="text-2xl font-semibold leading-tight">{item.item_name}</h2>
        {item.description && <p className="text-base text-muted-foreground">{item.description}</p>}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {social && <span className="font-medium text-primary">{t(social.key, { count: social.count })}</span>}
          {repeat !== null && <span>{t('ordering.social.repeatIn100', { n: repeat })}</span>}
          {item.prep_minutes ? <span>{t('ordering.item.prepTime', { min: item.prep_minutes })}</span> : null}
        </div>
        {soldOut ? (
          <p className="rounded-xl bg-muted p-3 text-center font-medium">{t('ordering.error.itemUnavailable', { item: item.item_name })}</p>
        ) : (
          <div className="flex items-center gap-3 pt-2">
            <div className="flex items-center rounded-xl border" role="group">
              <button
                type="button"
                onClick={() => setQty((q) => Math.max(1, q - 1))}
                disabled={qty <= 1}
                aria-label={t('web.menu.qtyDown')}
                className="h-12 w-12 text-xl disabled:opacity-40"
              >
                −
              </button>
              <span className="hp-num w-8 text-center font-semibold" aria-live="polite" data-testid="sheet-qty">
                {qty}
              </span>
              <button type="button" onClick={() => setQty((q) => q + 1)} aria-label={t('web.menu.qtyUp')} className="h-12 w-12 text-xl">
                +
              </button>
            </div>
            <button
              type="button"
              onClick={() => onAdd(item, qty)}
              className="hp-press hp-num flex-1 rounded-xl bg-primary py-4 text-base font-semibold text-primary-foreground"
            >
              {t('web.menu.addCta', { total: formatMoney(item.rate * qty, currency) })}
            </button>
          </div>
        )}
        {!soldOut && canCustomise && (
          <button
            type="button"
            onClick={() => onCustomise(item)}
            className="w-full py-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {t('web.menu.customise')}
          </button>
        )}
      </div>
    </Sheet>
  )
}
