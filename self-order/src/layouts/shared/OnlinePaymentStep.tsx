import { useRef, useState } from 'react'
import type { PortalPayment } from '../../lib/api'
import {
  PaymentApiError,
  createPayment,
  getPayment,
  isOpen,
  isPaid,
  mockCheckout,
  newPaymentKey,
  type MockOutcome,
  type OnlinePayment,
} from '../../lib/onlinePayment'
import MockPaymentSheet from './MockPaymentSheet'

export interface OnlinePaymentStepProps {
  config: PortalPayment
  session: string
  invoice: string
  /** The order is already paid, here or on another device. */
  paid?: boolean
  onPaid?: () => void
  /** Poll spacing and count while the provider confirms (delayed webhook). */
  pollMs?: number
  maxPolls?: number
}

type Phase = 'idle' | 'working' | 'sheet' | 'paid' | 'failed' | 'pending' | 'unavailable'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Pay online for a placed portal order (payments.v1.md): create the payment,
 * run the provider launcher (the mock sheet today), then read the status
 * until the provider confirms. Paid, failed (retry), pending (check again)
 * and unavailable (pay at the counter) all have a visible state.
 */
function OnlinePaymentStep({ config, session, invoice, paid = false, onPaid, pollMs = 1500, maxPolls = 8 }: OnlinePaymentStepProps) {
  const [ownPhase, setPhase] = useState<Phase>('idle')
  const phase: Phase = paid && (ownPhase === 'idle' || ownPhase === 'failed' || ownPhase === 'pending') ? 'paid' : ownPhase
  const [payment, setPayment] = useState<OnlinePayment | null>(null)
  const [challenge, setChallenge] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const keyRef = useRef<string | null>(null)

  function settle(p: OnlinePayment) {
    setPayment(p)
    if (isPaid(p)) {
      keyRef.current = null
      setPhase('paid')
      onPaid?.()
    } else if (isOpen(p)) {
      setPhase('pending')
    } else {
      keyRef.current = null
      setMessage(p.failure_reason === 'card_declined' ? 'The card was declined.' : null)
      setPhase('failed')
    }
  }

  async function poll(p: OnlinePayment) {
    let cur = p
    for (let i = 0; i < maxPolls && ['PENDING', 'AUTHORIZED', 'CREATED'].includes(cur.state); i++) {
      await sleep(pollMs)
      cur = await getPayment(config, session, cur.payment)
    }
    settle(cur)
  }

  async function start() {
    setPhase('working')
    setMessage(null)
    keyRef.current ??= newPaymentKey()
    try {
      const p = await createPayment(config, session, invoice, keyRef.current)
      setPayment(p)
      if (!isOpen(p)) return settle(p)
      if (p.provider !== 'mock' || !config.endpoints.mock_checkout) {
        setMessage('This payment method is not supported on this page yet. Please pay at the counter.')
        setPhase('unavailable')
        return
      }
      setChallenge(p.state === 'REQUIRES_ACTION')
      setPhase('sheet')
    } catch (err) {
      fail(err)
    }
  }

  async function choose(outcome: MockOutcome) {
    if (!payment) return
    setPhase('working')
    try {
      const p = await mockCheckout(config, session, payment.payment, outcome)
      setPayment(p)
      if (p.state === 'REQUIRES_ACTION') {
        setChallenge(true)
        setPhase('sheet')
        return
      }
      if (outcome === 'cancel') {
        keyRef.current = null
        setPhase('idle')
        return
      }
      await poll(p)
    } catch (err) {
      fail(err)
    }
  }

  async function checkAgain() {
    if (!payment) return
    setPhase('working')
    try {
      settle(await getPayment(config, session, payment.payment, true))
    } catch (err) {
      fail(err)
    }
  }

  function fail(err: unknown) {
    if (err instanceof PaymentApiError && err.code === 'PAYMENT_NOT_AVAILABLE') {
      setMessage(err.message)
      setPhase('unavailable')
      return
    }
    if (err instanceof PaymentApiError && err.code === 'ALREADY_PAID') {
      setPhase('paid')
      onPaid?.()
      return
    }
    keyRef.current = null
    setMessage(err instanceof Error ? err.message : null)
    setPhase('failed')
  }

  const amount = payment ? `${payment.amount.currency} ${payment.amount.amount}` : ''

  return (
    <section className="mt-6 w-full max-w-xs" aria-label="Payment" data-testid="online-payment">
      {phase === 'paid' && (
        <div className="rounded-lg border border-green-600/40 bg-green-50 p-3 text-sm font-medium text-green-800" data-testid="payment-paid">
          {amount ? `Paid ${amount}.` : 'Paid.'} Thank you!
        </div>
      )}
      {phase === 'pending' && (
        <div data-testid="payment-pending">
          <p className="text-sm">Waiting for the payment provider to confirm.</p>
          <button type="button" className="mt-2 w-full rounded-lg border px-4 py-2" data-testid="payment-check" onClick={checkAgain}>
            Check again
          </button>
        </div>
      )}
      {phase === 'unavailable' && (
        <p className="text-sm text-muted-foreground" data-testid="payment-unavailable">
          {message ?? 'Online payment is not available. Please pay at the counter.'}
        </p>
      )}
      {(phase === 'idle' || phase === 'failed' || phase === 'working' || phase === 'sheet') && (
        <>
          {phase === 'failed' && (
            <p className="mb-2 text-sm text-destructive" data-testid="payment-failed">
              {message ?? 'Payment failed.'} Try again or pay at the counter.
            </p>
          )}
          <button
            type="button"
            className="w-full rounded-lg bg-primary px-4 py-3 font-medium text-primary-foreground disabled:opacity-60"
            data-testid="payment-start"
            disabled={phase === 'working' || phase === 'sheet'}
            onClick={start}
          >
            {phase === 'working' ? 'Processing…' : phase === 'failed' ? 'Try again' : 'Pay online'}
          </button>
          <p className="mt-1 text-xs text-muted-foreground">Or pay at the counter.</p>
        </>
      )}
      {phase === 'sheet' && <MockPaymentSheet amount={amount} challenge={challenge} onChoose={choose} />}
    </section>
  )
}

export default OnlinePaymentStep
