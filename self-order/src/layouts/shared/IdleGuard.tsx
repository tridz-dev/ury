import { useCallback, useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@ury/ui'
import type { useOrderingSession } from '../../hooks/useOrderingSession'
import { pageLocale, translate } from '../../i18n'
import type { OrderingContext } from '../../lib/api'

const WARNING_MS = 15000
/** A server that names no time: short, the next guest at a public screen must not find this one's cart. */
const DEFAULT_IDLE_MS = 90000
const ACTIVITY = ['pointerdown', 'keydown', 'wheel'] as const

function idleMs(context: OrderingContext | null): number {
  if (context?.idle_timeout_seconds) return context.idle_timeout_seconds * 1000
  if (context?.session_idle_timeout_minutes) return context.session_idle_timeout_minutes * 60000
  return DEFAULT_IDLE_MS
}

type Session = Pick<
  ReturnType<typeof useOrderingSession>,
  'context' | 'loading' | 'submitting' | 'payingOnline' | 'cartCount' | 'order' | 'screen' | 'resetSession'
>

/**
 * Clears a kiosk or tablet its guest has walked away from: a countdown first,
 * on every screen, and any touch keeps the order. It waits while an order or
 * a payment is on its way, and starts counting again when `resetSession` keeps
 * the page because one of them has no answer yet.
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
  return (
    <Dialog open={secondsLeft !== null} onOpenChange={(open) => !open && stay()}>
      <DialogContent onClose={stay}>
        <DialogHeader>
          <DialogTitle>{translate(locale, 'idle.title')}</DialogTitle>
        </DialogHeader>
        <p className="text-base text-muted-foreground">{translate(locale, 'idle.countdown', { n: secondsLeft ?? 0 })}</p>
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
