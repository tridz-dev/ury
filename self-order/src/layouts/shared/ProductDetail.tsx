import { useEffect, useState } from 'react'
import { formatMoney, priceLine, shortOptionName } from '../../lib/cartLine'
import { getCustomerProduct, type MenuItem, type ProductDetail as ProductDetailData, type ProductOption } from '../../lib/api'
import { IMAGE_CONFIG } from '../../lib/imageConfig'
import ResponsiveImg from './ResponsiveImg'

export interface ProductDetailProps {
  /** Session token for the `get_customer_product` lookup. */
  session: string
  /** Item code to fetch detail for. */
  itemCode: string
  /**
   * Base menu item this detail screen was opened from — used for its
   * `rate`/`item_image` fallback and as the `item` passed to `onAddToCart`,
   * since `addToCart(item, options)` expects a full `MenuItem`, not the
   * narrower `ProductDetail` shape `get_customer_product` returns.
   */
  menuItem: MenuItem
  /** Full menu, to price the chosen variant and add-ons like the cart does. */
  menu?: MenuItem[]
  /** Portal currency shown next to prices. */
  currency?: string | null
  /** Called with the same options shape `useOrderingSession`'s `addToCart` accepts. */
  onAddToCart: (item: MenuItem, options: { comment?: string; variant?: string; addons?: string[] }) => void
  onBack: () => void
}

/**
 * Product detail screen/sheet: fetches richer detail for a single item
 * (description, larger image, variants, add-ons) via `get_customer_product`,
 * and lets the customer pick a variant/add-ons and quantity before adding
 * to cart. Purely presentational about navigation — callers wire `onBack`/
 * `onAddToCart` to whatever the hosting layout's navigation is.
 */
function ProductDetail({ session, itemCode, menuItem, menu = [], currency, onAddToCart, onBack }: ProductDetailProps) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [detail, setDetail] = useState<ProductDetailData | null>(null)
  const [qty, setQty] = useState(1)
  const [selectedVariant, setSelectedVariant] = useState<string | null>(null)
  const [selectedAddons, setSelectedAddons] = useState<string[]>([])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setDetail(null)
    setQty(1)
    setSelectedVariant(null)
    setSelectedAddons([])

    getCustomerProduct(session, itemCode)
      .then((data) => {
        if (!cancelled) setDetail(data)
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load this item. Please try again.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [session, itemCode])

  function toggleAddon(addonCode: string) {
    setSelectedAddons((prev) =>
      prev.includes(addonCode) ? prev.filter((code) => code !== addonCode) : [...prev, addonCode],
    )
  }

  function handleAddToCart() {
    for (let i = 0; i < qty; i += 1) {
      onAddToCart(menuItem, {
        variant: selectedVariant ?? undefined,
        addons: selectedAddons.length > 0 ? selectedAddons : undefined,
      })
    }
    onBack()
  }

  if (loading) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
        <div className="text-muted-foreground">Loading item...</div>
        <button onClick={onBack} className="text-sm underline">
          Back
        </button>
      </div>
    )
  }

  if (error || !detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="text-destructive">{error ?? 'Item not found.'}</div>
        <button onClick={onBack} className="rounded-full border px-4 py-2 text-sm font-medium">
          Back to menu
        </button>
      </div>
    )
  }

  const image = detail.image ?? menuItem.item_image
  // Price the selection like the cart does, with the detail's option rates.
  const optionItems = [...detail.variants, ...detail.addons]
    .filter((o) => o.rate != null)
    .map((o) => ({ item: o.item_code, item_name: o.item_name, rate: o.rate as number }) as MenuItem)
  const priceMenu = [...menu, ...optionItems]
  const unit = priceLine({ item: menuItem, variant: selectedVariant ?? undefined, addons: selectedAddons }, priceMenu).unitPrice

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 px-4 py-3 backdrop-blur">
        <button onClick={onBack} className="min-h-11 rounded-md border px-3 py-2 text-sm font-medium" aria-label="Back to menu">
          ← Back to menu
        </button>
      </div>

      {image && (
        <ResponsiveImg
          src={image}
          alt={detail.item_name}
          width={IMAGE_CONFIG.heroWidth}
          height={IMAGE_CONFIG.heroHeight}
          sizes={IMAGE_CONFIG.heroSizes}
          variants={detail.image ? detail.image_variants : menuItem.item_image_variants}
          priority
          className="w-full object-cover"
        />
      )}

      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-6">
        <div>
          <h1 className="text-xl font-semibold">{detail.item_name}</h1>
          {detail.description && <p className="mt-1 text-muted-foreground">{detail.description}</p>}
        </div>

        <div className="text-lg font-medium">{formatMoney(menuItem.rate, currency)}</div>

        {detail.variants.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="text-sm font-semibold">Variants</div>
            <div className="flex flex-col gap-2">
              {detail.variants.map((variant) => (
                <OptionRow
                  key={variant.item_code}
                  option={variant}
                  label={shortOptionName(detail.item_name, variant.item_name)}
                  currency={currency}
                  selected={selectedVariant === variant.item_code}
                  onSelect={() =>
                    setSelectedVariant((prev) => (prev === variant.item_code ? null : variant.item_code))
                  }
                />
              ))}
            </div>
          </div>
        )}

        {detail.addons.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="text-sm font-semibold">Add-ons</div>
            <div className="flex flex-col gap-2">
              {detail.addons.map((addon) => (
                <OptionRow
                  key={addon.item_code}
                  option={addon}
                  currency={currency}
                  prefix="+ "
                  selected={selectedAddons.includes(addon.item_code)}
                  onSelect={() => toggleAddon(addon.item_code)}
                />
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center gap-4">
          <button
            onClick={() => setQty((q) => Math.max(1, q - 1))}
            className="h-11 w-11 rounded-full border text-lg font-semibold"
            aria-label="Decrease quantity"
          >
            −
          </button>
          <div className="w-6 text-center font-medium">{qty}</div>
          <button
            onClick={() => setQty((q) => q + 1)}
            className="h-11 w-11 rounded-full border text-lg font-semibold"
            aria-label="Increase quantity"
          >
            +
          </button>
        </div>

        <button
          onClick={handleAddToCart}
          className="mt-2 rounded-full bg-primary px-4 py-3 font-semibold text-primary-foreground"
        >
          Add to cart · {formatMoney(unit * qty, currency)}
        </button>
      </div>
    </div>
  )
}

interface OptionRowProps {
  option: ProductOption
  selected: boolean
  onSelect: () => void
  /** Display name; defaults to the option's item name. */
  label?: string
  currency?: string | null
  /** Shown before the price, e.g. "+ " for add-ons. */
  prefix?: string
}

/** A single variant/add-on row. `rate` renders a fallback dash when null (see `ProductOption`). */
function OptionRow({ option, selected, onSelect, label, currency, prefix = '' }: OptionRowProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`flex min-h-12 items-center justify-between gap-3 rounded-lg border px-4 py-3 text-start ${
        selected ? 'border-primary bg-primary/10 font-medium' : 'border-border'
      }`}
    >
      <span>{label ?? option.item_name}</span>
      <span className="whitespace-nowrap text-muted-foreground">
        {option.rate == null ? '—' : `${prefix}${formatMoney(option.rate, currency)}`}
      </span>
    </button>
  )
}

export default ProductDetail
