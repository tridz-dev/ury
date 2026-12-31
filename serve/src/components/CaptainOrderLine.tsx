import { useState } from 'react'
import { MessageSquare, Minus, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { Button, cn } from '@ury/ui'
import { formatCurrency } from '@ury/core'
import type { OrderDeltaLine } from '../hooks/useTableOrderContext'
import { t } from '../i18n'

interface CaptainOrderLineProps {
  line: OrderDeltaLine
  /** 'confirmed' = already sent, 'delta' = new or increased, 'reduction' = waiting to be taken off. */
  variant: 'confirmed' | 'delta' | 'reduction'
  /** Only the open line shows its controls. */
  open: boolean
  onToggle: () => void
  disabled?: boolean
  /** The dish's picture on the menu. Without one the line is text only. */
  imageUrl?: string | null
  onIncrement?: () => void
  onDecrement?: () => void
  onRemove?: () => void
  /** The captain may not take sent items off: say so instead of showing a dead button. */
  removeBlocked?: boolean
  onRestore?: () => void
  onEditNote?: () => void
}

/** One line of the order: quantity, name, amount. Tap it to change it. */
export default function CaptainOrderLine({
  line,
  variant,
  open,
  onToggle,
  disabled,
  imageUrl,
  onIncrement,
  onDecrement,
  onRemove,
  removeBlocked,
  onRestore,
  onEditNote,
}: CaptainOrderLineProps) {
  const [failedImage, setFailedImage] = useState<string | null>(null)
  const qty = variant === 'confirmed' ? line.confirmedQty : Math.abs(line.delta)
  // A plus or minus only where the kitchen already has some of this item.
  const sign = variant === 'reduction' ? '−' : variant === 'delta' && line.baseQty > 0 ? '+' : ''
  const editable = Boolean(onIncrement || onDecrement || onRemove || onRestore || onEditNote || removeBlocked)

  const summary = (
    <>
      <span className="w-7 shrink-0 text-base font-semibold tabular-nums" dir="ltr">
        {sign}
        {qty}
      </span>
      {imageUrl && imageUrl !== failedImage && (
        <img
          src={imageUrl}
          alt=""
          loading="lazy"
          draggable={false}
          className="h-14 w-14 shrink-0 rounded-md bg-muted object-cover"
          onError={() => setFailedImage(imageUrl)}
        />
      )}
      <span className="min-w-0 flex-1">
        <span className={cn('block break-words text-base font-medium', variant === 'reduction' && 'line-through')}>
          {line.name}
        </span>
        {line.comment && <span className="block break-words text-sm text-muted-foreground">{line.comment}</span>}
      </span>
      <span className="shrink-0 text-base tabular-nums">{formatCurrency(line.price * qty)}</span>
    </>
  )
  const rowClass = 'flex min-h-12 w-full items-start gap-3 px-4 py-3 text-start text-foreground'

  if (!editable) return <div className={rowClass}>{summary}</div>

  return (
    <div className={cn(open && 'bg-primary-tint')}>
      <Button
        type="button"
        variant="ghost"
        className={cn(
          rowClass,
          'h-auto justify-start whitespace-normal rounded-none font-normal leading-6 tracking-normal',
          'hover:bg-transparent active:scale-100'
        )}
        aria-expanded={open}
        onClick={onToggle}
      >
        {summary}
      </Button>
      {open && (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3" data-testid="line-controls">
          {(onDecrement || onIncrement) && (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t('serve.one_less')}
                onClick={onDecrement}
                disabled={disabled || !onDecrement}
              >
                <Minus className="h-5 w-5" aria-hidden />
              </Button>
              <span className="w-8 text-center text-base font-semibold tabular-nums">{line.curQty}</span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t('serve.one_more')}
                onClick={onIncrement}
                disabled={disabled || !onIncrement}
              >
                <Plus className="h-5 w-5" aria-hidden />
              </Button>
            </div>
          )}
          {onEditNote && (
            <Button type="button" variant="outline" size="touch" onClick={onEditNote} disabled={disabled}>
              <MessageSquare className="h-5 w-5" aria-hidden />
              {t('serve.note')}
            </Button>
          )}
          {onRemove && variant !== 'reduction' && (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="text-destructive hover:text-destructive"
              onClick={onRemove}
              disabled={disabled}
            >
              <Trash2 className="h-5 w-5" aria-hidden />
              {t('serve.remove')}
            </Button>
          )}
          {onRestore && (
            <Button type="button" variant="outline" size="touch" onClick={onRestore} disabled={disabled}>
              <RotateCcw className="h-5 w-5" aria-hidden />
              {t('serve.undo')}
            </Button>
          )}
          {removeBlocked && <p className="basis-full text-sm text-foreground">{t('serve.cannot_remove')}</p>}
        </div>
      )}
    </div>
  )
}
