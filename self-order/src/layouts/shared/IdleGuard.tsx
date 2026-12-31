import { useCallback, useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ury/ui'
import type { useOrderingSession } from '../../hooks/useOrderingSession'
import { dirFor, pageLocale, translate, type MessageKey } from '../../i18n'
import type { OrderingContext } from '../../lib/api'
import { loadPendingOrder } from '../../lib/idempotency'
import ClosedOrderDialog from './ClosedOrderDialog'

const WARNING_MS = 15000
/** A kiosk the server names no time for: the next guest at a public screen must not find this one's cart. */
const KIOSK_IDLE_MS = 90000
const ACTIVITY = ['pointerdown', 'keydown', 'wheel'] as const

function idleMs(context: OrderingContext | null): number {
  if (context?.idle_timeout_seconds) return context.idle_timeout_seconds * 1000
  if (context?.source === 'Kiosk') return KIOSK_IDLE_MS
  return (context?.session_idle_timeout_minutes || 30) * 60000
}

type Session = Pick<
  ReturnType<typeof useOrderingSession>,
  | 'context' | 'loading' | 'submitting' | 'payingOnline' | 'cartCount' | 'order' | 'screen' | 'resetSession'
  | 'unfinished' | 'continueUnfinished' | 'closed' | 'paymentStarted'
>

/** What the end of the countdown does to this guest's order. */
function warning({ context, cartCount, order, paymentStarted }: Session): MessageKey {
  if (paymentStarted) return 'idle.payment'
  // Sent, but not known to have arrived: the server is asked first, so promise nothing about it.
  if (context && loadPendingOrder(context.session)) return 'idle.restart'
  if (order?.invoice) return cartCount > 0 ? 'idle.orderedCart' : 'idle.ordered'
  return cartCount > 0 ? 'idle.cart' : 'idle.restart'
}

/**
 * Clears a kiosk or tablet its guest has walked away from: a countdown first,
 * on every screen, and any touch keeps the order. It waits while an order or
 * a payment is on its way, and starts counting again when `resetSession` keeps
 * the page because one of them has no answer yet. Such a page then asks whose
 * order it is, so that the next guest does not add to it.
 */
function IdleGuard({ session }: { session: Session }) {
  const { context, cartCount, order, screen } = session
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const lastTouch = useRef(performance.now())
  const latest = useRef(session)
  latest.current = session

  // Nothing to clear on a tablet: only renew its session now and then.
  const untouched = context?.source !== 'Kiosk' && cartCount === 0 && !order?.invoice && screen === 'menu'
  const total = untouched ? Math.max(idleMs(context), (context?.session_idle_timeout_minutes || 30) * 60000) : idleMs(context)

  const stay = useCallback(() => {
    lastTouch.current = performance.now()
    setSecondsLeft(null)
  }, [])

  useEffect(() => {
    // The dialog closes on the next tick, not under the finger that touches it.
    const touched = () => {
      lastTouch.current = performance.now()
    }
    const warnFor = Math.min(WARNING_MS, total / 2)
    const timer = setInterval(() => {
      const { loading, submitting, payingOnline, resetSession } = latest.current
      if (loading || submitting || payingOnline) return stay()
      const left = total - (performance.now() - lastTouch.current)
      if (left > warnFor) return setSecondsLeft(null)
      if (left > 0) return setSecondsLeft(Math.ceil(left / 1000))
      stay()
      resetSession({ idle: true })
    }, 1000)
    ACTIVITY.forEach((name) => window.addEventListener(name, touched, { passive: true }))
    return () => {
      clearInterval(timer)
      ACTIVITY.forEach((name) => window.removeEventListener(name, touched))
    }
  }, [total, stay])

  const locale = pageLocale()
  if (session.closed) {
    return <ClosedOrderDialog open unsent={cartCount > 0} onStartAgain={() => session.resetSession({ another: true })} />
  }
  if (session.unfinished) {
    return (
      <>
      {/* The order behind may be someone else's: cover it, the dialog only dims. */}
      <div data-testid="order-cover" aria-hidden="true" className="fixed inset-0 z-50 bg-background" />
      <Dialog open closeOnEscape={false} dir={dirFor(locale)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{translate(locale, 'unfinished.title')}</DialogTitle>
            <DialogDescription className="text-base">{translate(locale, 'unfinished.text')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              onClick={() => session.resetSession({ another: true })}
              className="w-full rounded-md border py-3 text-base font-medium"
            >
              {translate(locale, 'unfinished.start')}
            </button>
            <button
              onClick={session.continueUnfinished}
              className="w-full rounded-md bg-primary py-3 text-base font-medium text-primary-foreground"
            >
              {translate(locale, 'unfinished.continue')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </>
    )
  }
  return (
    <Dialog open={secondsLeft !== null} onOpenChange={(open) => !open && stay()} dir={dirFor(locale)}>
      <DialogContent onClose={stay}>
        <DialogHeader>
          <DialogTitle>{translate(locale, 'idle.title')}</DialogTitle>
          <DialogDescription className="text-base">
            {translate(locale, warning(session), { n: secondsLeft ?? 0 })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <button
            onClick={stay}
            className="w-full rounded-md bg-primary py-3 text-base font-medium text-primary-foreground"
          >
            {translate(locale, 'idle.stay')}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default IdleGuard
