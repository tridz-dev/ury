import { formatCurrency } from '@ury/core'
import type { MenuItem, OrderingCapabilities } from '../../lib/api'

type Cart = Record<string, { item: MenuItem; qty: number }>

interface MenuGridProps {
  menu: MenuItem[]
  cart: Cart
  capabilities: OrderingCapabilities | undefined
  onAdd: (item: MenuItem) => void
  /** Tailwind grid classes (columns/gap) — differs between Tablet and Kiosk. */
  gridClassName: string
  /** Tailwind classes for each card — controls touch-target size. */
  cardClassName: string
  imageClassName?: string
}

/**
 * Category-free scrollable grid of menu items. Shared visual language
 * between TabletLayout and LandscapeKioskLayout — only the sizing classes
 * differ (larger cards, more columns on the kiosk).
 */
function MenuGrid({ menu, cart, capabilities, onAdd, gridClassName, cardClassName, imageClassName }: MenuGridProps) {
  return (
    <div className={gridClassName}>
      {menu.map((item) => (
        <button key={item.item} onClick={() => onAdd(item)} className={cardClassName}>
          {capabilities?.show_item_images && item.item_image && (
            <img
              src={item.item_image}
              alt={item.item_name}
              className={imageClassName ?? 'w-full object-cover'}
            />
          )}
          <div className="flex flex-1 flex-col gap-1 p-3">
            <div className="font-medium">{item.item_name}</div>
            {item.allergens && item.allergens.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {item.allergens.map((a) => (
                  <span
                    key={a.name}
                    title={a.name}
                    className="rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-800"
                  >
                    {a.icon ? `${a.icon} ` : ''}{a.code}
                  </span>
                ))}
              </div>
            )}
            <div className="text-muted-foreground tabular-nums">{formatCurrency(item.rate)}</div>
            {cart[item.item] && (
              <div className="mt-1 text-sm font-semibold text-primary">In cart: {cart[item.item].qty}</div>
            )}
          </div>
        </button>
      ))}
    </div>
  )
}

export default MenuGrid
