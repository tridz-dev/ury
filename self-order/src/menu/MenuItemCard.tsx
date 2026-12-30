import { memo } from 'react'
import ResponsiveImg from '../layouts/shared/ResponsiveImg'
import { IMAGE_CONFIG } from '../lib/imageConfig'
import { formatMoney } from '../lib/cartLine'
import { useI18n } from '../i18n'
import { socialLine, type FlagshipItem } from './menuModel'

export interface MenuItemCardProps {
  item: FlagshipItem
  qty: number
  currency?: string | null
  showImage: boolean
  /** Rail cards stack the photo above; list cards sit the photo at the end. */
  variant: 'rail' | 'row'
  priority?: boolean
  onOpen: (item: FlagshipItem) => void
  onAdd: (item: FlagshipItem) => void
}

function MenuItemCard({ item, qty, currency, showImage, variant, priority, onOpen, onAdd }: MenuItemCardProps) {
  const { t } = useI18n()
  const soldOut = !!item.disabled
  const social = socialLine(item)
  const price = formatMoney(item.rate, currency)
  const photo = showImage && item.item_image ? (
    <ResponsiveImg
      src={item.item_image}
      variants={item.item_image_variants}
      alt=""
      width={IMAGE_CONFIG.cardWidth}
      height={IMAGE_CONFIG.cardHeight}
      sizes={variant === 'rail' ? '(min-width: 1024px) 200px, 160px' : '(min-width: 1024px) 128px, 96px'}
      priority={priority}
      className="h-full w-full object-cover"
    />
  ) : null

  const addButton = !soldOut && (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onAdd(item)
      }}
      aria-label={t('web.menu.addOne', { item: item.item_name })}
      className="hp-press flex h-11 min-w-11 items-center justify-center rounded-full bg-primary px-3 text-sm font-semibold text-primary-foreground shadow-sm"
    >
      {qty > 0 ? (
        <span key={qty} className="hp-bump hp-num" aria-label={t('web.menu.inCart', { count: qty })}>
          {qty}
        </span>
      ) : (
        <span aria-hidden="true">+</span>
      )}
    </button>
  )

  if (variant === 'rail') {
    return (
      <article
        className={`hp-press flex cursor-pointer flex-col overflow-hidden rounded-2xl border bg-card ${soldOut ? 'opacity-60' : ''}`}
        onClick={() => onOpen(item)}
        data-testid={`menu-card-${item.item}`}
      >
        <div className="relative aspect-square w-full bg-muted">
          {photo}
          <div className="absolute" style={{ insetBlockEnd: '0.5rem', insetInlineEnd: '0.5rem' }}>
            {addButton}
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-1 p-3">
          <h3 className="hp-clamp-2 text-sm font-semibold leading-snug">{item.item_name}</h3>
          <p className="hp-num mt-auto text-sm text-muted-foreground">{soldOut ? t('ordering.badge.soldOut') : price}</p>
        </div>
      </article>
    )
  }

  return (
    <article
      className={`hp-press flex cursor-pointer items-stretch gap-3 rounded-2xl border bg-card p-3 ${soldOut ? 'opacity-60' : ''}`}
      onClick={() => onOpen(item)}
      data-testid={`menu-card-${item.item}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h3 className="text-base font-semibold leading-snug">{item.item_name}</h3>
        {item.description && <p className="hp-clamp-2 text-sm text-muted-foreground">{item.description}</p>}
        {social && <p className="text-xs font-medium text-primary">{t(social.key, { count: social.count })}</p>}
        <div className="mt-auto flex items-center justify-between gap-2 pt-1">
          <span className="hp-num text-sm font-semibold">{soldOut ? t('ordering.badge.soldOut') : price}</span>
          {!photo && addButton}
        </div>
      </div>
      {photo && (
        <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-xl bg-muted lg:h-32 lg:w-32">
          {photo}
          <div className="absolute" style={{ insetBlockEnd: '0.25rem', insetInlineEnd: '0.25rem' }}>
            {addButton}
          </div>
        </div>
      )}
    </article>
  )
}

export default memo(MenuItemCard)
