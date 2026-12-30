import { useEffect, useState } from 'react'
import { Minus, Plus, X } from 'lucide-react'
import { Button } from './button'
import { Dialog, DialogContent } from './dialog'
import { Input } from './input'
import { cn } from '../lib/cn'
import { selectedClass } from '../lib/selected'

export interface ProductOption {
  id: string
  name: string
  priceLabel: string
}

export interface ProductConfiguratorLabels {
  specialInstructions: string
  specialInstructionsPlaceholder: string
  quantity: string
  variants: string
  addons: string
  loadingAddons: string
  noAddons: string
  total: string
  submit: string
}

export interface ProductConfiguratorProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  itemName: string
  itemCode: string
  courseLabel?: string
  imageUrl?: string | null
  quantity: string
  onQuantityChange: (value: string) => void
  onQuantityBlur?: () => void
  onIncrement: () => void
  onDecrement: () => void
  comments: string
  onCommentsChange: (value: string) => void
  variants: ProductOption[]
  selectedVariantId?: string | null
  onSelectVariant: (id: string) => void
  addons: ProductOption[]
  selectedAddonIds: string[]
  onToggleAddon: (id: string) => void
  addonsLoading?: boolean
  addonsError?: string | null
  totalLabel: string
  submitDisabled?: boolean
  onSubmit: () => void
  labels: ProductConfiguratorLabels
}

export function ProductConfigurator({
  open,
  onOpenChange,
  itemName,
  itemCode,
  courseLabel,
  imageUrl,
  quantity,
  onQuantityChange,
  onQuantityBlur,
  onIncrement,
  onDecrement,
  comments,
  onCommentsChange,
  variants,
  selectedVariantId,
  onSelectVariant,
  addons,
  selectedAddonIds,
  onToggleAddon,
  addonsLoading,
  addonsError,
  totalLabel,
  submitDisabled,
  onSubmit,
  labels,
}: ProductConfiguratorProps) {
  const [imageFailed, setImageFailed] = useState(false)
  const showImage = Boolean(imageUrl) && !imageFailed

  useEffect(() => {
    setImageFailed(false)
  }, [imageUrl])

  const choice = (selected: boolean) =>
    cn(
      'h-auto min-h-12 w-full justify-between gap-3 whitespace-normal rounded-lg px-3 py-2 text-start text-sm leading-tight',
      selected && cn(selectedClass, 'hover:border-primary hover:bg-primary-tint hover:text-primary')
    )
  const heading = 'mb-2 text-sm font-medium text-muted-foreground'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent variant="large" className="flex max-h-dialog-max-h flex-col" showCloseButton={false}>
        <div className="flex flex-shrink-0 items-center gap-4 border-b border-border py-4 pe-3 ps-6">
          {showImage && (
            <div className="h-16 w-16 flex-shrink-0 overflow-hidden rounded-lg">
              <img
                src={imageUrl!}
                alt={itemName}
                className="h-full w-full object-cover"
                onError={() => setImageFailed(true)}
              />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold leading-tight text-foreground">{itemName}</h2>
            <p className="mt-1 truncate text-sm text-muted-foreground">
              {courseLabel ? `${courseLabel} · ${itemCode}` : itemCode}
            </p>
          </div>
          <Button type="button" onClick={() => onOpenChange(false)} variant="ghost" size="icon" aria-label="Close">
            <X className="h-5 w-5" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {variants.length > 0 && (
            <section>
              <h3 className={heading}>{labels.variants}</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {variants.map((variant) => (
                  <Button
                    key={variant.id}
                    type="button"
                    onClick={() => onSelectVariant(variant.id)}
                    variant="outline"
                    aria-pressed={variant.id === selectedVariantId}
                    className={choice(variant.id === selectedVariantId)}
                  >
                    <span>{variant.name}</span>
                    <span className="whitespace-nowrap tabular-nums">{variant.priceLabel}</span>
                  </Button>
                ))}
              </div>
            </section>
          )}

          {addonsLoading ? (
            <p className="text-sm text-muted-foreground">{labels.loadingAddons}</p>
          ) : addonsError ? (
            <p className="text-sm text-destructive">{addonsError}</p>
          ) : addons.length > 0 ? (
            <section>
              <h3 className={heading}>{labels.addons}</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {addons.map((addon) => (
                  <Button
                    key={addon.id}
                    type="button"
                    onClick={() => onToggleAddon(addon.id)}
                    variant="outline"
                    aria-pressed={selectedAddonIds.includes(addon.id)}
                    className={choice(selectedAddonIds.includes(addon.id))}
                  >
                    <span>{addon.name}</span>
                    <span className="whitespace-nowrap tabular-nums">+{addon.priceLabel}</span>
                  </Button>
                ))}
              </div>
            </section>
          ) : null}

          <section>
            <h3 className={heading}>{labels.specialInstructions}</h3>
            <Input
              size="lg"
              aria-label={labels.specialInstructions}
              placeholder={labels.specialInstructionsPlaceholder}
              value={comments}
              onChange={(e) => onCommentsChange(e.target.value)}
            />
          </section>
        </div>

        <div className="flex flex-shrink-0 flex-wrap items-center gap-4 border-t border-border px-6 py-4">
          <div
            className="flex h-14 items-center rounded-md border border-input px-1"
            role="group"
            aria-label={labels.quantity}
          >
            <Button
              type="button"
              onClick={onDecrement}
              variant="ghost"
              size="icon"
              aria-label={`Decrease ${labels.quantity}`}
            >
              <Minus className="h-5 w-5" />
            </Button>
            <Input
              type="number"
              min="0"
              max="99"
              value={quantity}
              onChange={(e) => onQuantityChange(e.target.value)}
              onBlur={() => onQuantityBlur?.()}
              aria-label={labels.quantity}
              className="h-11 w-14 border-0 bg-transparent px-0 text-center text-base font-semibold shadow-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            <Button
              type="button"
              onClick={onIncrement}
              variant="ghost"
              size="icon"
              aria-label={`Increase ${labels.quantity}`}
            >
              <Plus className="h-5 w-5" />
            </Button>
          </div>
          <p className="ms-auto text-end">
            <span className="block text-sm text-muted-foreground">{labels.total}</span>
            <span className="block text-lg font-semibold leading-tight tabular-nums">{totalLabel}</span>
          </p>
          <Button
            type="button"
            onClick={onSubmit}
            size="xl"
            className="flex-1 basis-48"
            disabled={submitDisabled}
          >
            {labels.submit}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
