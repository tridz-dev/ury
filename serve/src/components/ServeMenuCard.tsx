import { useEffect, useRef, useState } from 'react'
import { Minus } from 'lucide-react'
import { Button, cn, selectedClass } from '@ury/ui'
import { formatCurrency } from '@ury/core'
import { getAvailabilityMessage, getItemAvailability, type ItemAvailability } from '../lib/availability-api'
import { t } from '../i18n'

interface Props {
  name: string
  price: number
  imageUrl: string | null
  item: string
  disabled?: boolean
  branch?: string | null
  company?: string | null
  /** Add one. */
  onAdd: () => void
  /** Open the options of this dish. */
  onConfigure: () => void
  quantity?: number
  onDecrement: () => void
  decrementDisabled?: boolean
}

const HOLD_MS = 500
const MOVE_SLOP_PX = 10
const DOUBLE_TAP_MS = 400

/** Fewer than this many left is worth telling the captain. */
const LOW_STOCK = 5

/**
 * One dish. Tap adds one; hold, double tap or Shift+Enter opens its options. The name, the price and the
 * controls each have their own place, so nothing covers anything at any width.
 */
export default function ServeMenuCard({
  name,
  price,
  imageUrl,
  item,
  disabled,
  branch,
  company,
  onAdd,
  onConfigure,
  quantity = 0,
  onDecrement,
  decrementDisabled,
}: Props) {
  const [availability, setAvailability] = useState<ItemAvailability | null>(null)
  const [imageFailed, setImageFailed] = useState(false)
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null)
  const opened = useRef(false)
  const lastTap = useRef(0)

  useEffect(() => {
    let cancelled = false
    if (!branch || !company || !item) {
      setAvailability(null)
      return
    }
    getItemAvailability({ item_code: item, branch, company })
      .then((result) => {
        if (!cancelled) setAvailability(result)
      })
      .catch(() => {
        if (!cancelled) setAvailability(null)
      })
    return () => {
      cancelled = true
    }
  }, [item, branch, company])

  const stopHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer)
    hold.current = null
  }
  useEffect(() => stopHold, [])

  // `available_qty == null` means there is no limit.
  const left = availability?.available_qty ?? null
  const unavailable = availability && (!availability.sellable || (left !== null && left <= 0))
  const stockText = unavailable
    ? getAvailabilityMessage(availability.reason_code)
    : left !== null && left < LOW_STOCK
      ? t('serve.n_left', { n: left })
      : null
  const off = disabled || Boolean(unavailable)

  const configure = () => {
    stopHold()
    opened.current = true
    onConfigure()
  }

  return (
    <div
      className={cn(
        'flex min-h-28 flex-col overflow-hidden rounded-lg border border-border bg-card',
        quantity > 0 && selectedClass,
        unavailable && 'bg-muted'
      )}
    >
      <Button
        type="button"
        variant="ghost"
        className={cn(
          'flex h-auto w-full flex-1 flex-col items-stretch justify-start gap-2 whitespace-normal rounded-none p-3 pb-1 text-start',
          'text-base font-medium leading-snug tracking-normal text-foreground hover:bg-transparent hover:text-foreground active:scale-100'
        )}
        disabled={off}
        aria-keyshortcuts="Shift+Enter"
        onPointerDown={(event) => {
          opened.current = false
          stopHold()
          hold.current = { x: event.clientX, y: event.clientY, timer: window.setTimeout(configure, HOLD_MS) }
        }}
        onPointerMove={(event) => {
          const start = hold.current
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_SLOP_PX) stopHold()
        }}
        onPointerUp={stopHold}
        onPointerCancel={stopHold}
        onPointerLeave={stopHold}
        onContextMenu={(event) => {
          event.preventDefault()
          if (!opened.current) configure()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.shiftKey) {
            event.preventDefault()
            configure()
          }
        }}
        onDoubleClick={configure}
        onClick={(event) => {
          if (opened.current) {
            opened.current = false
            return
          }
          // The second tap of a double tap opens the options; it does not add another.
          const now = event.timeStamp
          const isDouble = event.detail > 1 && now - lastTap.current < DOUBLE_TAP_MS
          lastTap.current = now
          if (!isDouble) onAdd()
        }}
      >
        {imageUrl && !imageFailed && (
          <img
            src={imageUrl}
            alt=""
            className="-mx-3 -mt-3 h-24 w-[calc(100%+1.5rem)] max-w-none object-cover"
            onError={() => setImageFailed(true)}
          />
        )}
        <span className="line-clamp-2 break-words">{name}</span>
      </Button>
      <div className="flex min-h-11 items-center gap-1 pb-1 pe-1 ps-3 text-foreground">
        <div className="min-w-0 flex-1 text-sm leading-tight">
          <p className="tabular-nums">{formatCurrency(price)}</p>
          {stockText && (
            <p className={cn('text-13', unavailable ? 'text-destructive' : 'text-warning')}>{stockText}</p>
          )}
        </div>
        {quantity > 0 && (
          <div
            role="group"
            aria-label={t('serve.item_quantity', { item: name, n: quantity })}
            className="flex shrink-0 items-center"
          >
            <span className="min-w-6 text-center text-lg font-semibold tabular-nums">{quantity}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('serve.decrease_item', { item: name })}
              onClick={onDecrement}
              disabled={decrementDisabled}
            >
              <Minus className="h-5 w-5" aria-hidden />
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
