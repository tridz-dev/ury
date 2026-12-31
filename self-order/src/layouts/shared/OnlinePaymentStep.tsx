import { useEffect, useRef, useState } from 'react'
import { getStatus, type PortalPayment } from '../../lib/api'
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
import { useI18n } from '../../i18n'
import MockPaymentSheet from './MockPaymentSheet'

export interface OnlinePaymentStepProps {
  config: PortalPayment
  session: string
  invoice: string
  /** Whether the whole order is paid, here or on another device. False also ends the paid view of this page. */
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
function OnlinePaymentStep({ config, session, invoice, paid, onPaid, pollMs = 1500, maxPolls = 8 }: OnlinePaymentStepProps) {
  const { t, locale } = useI18n()
  // The server's own texts are English only.
  const serverText = (err: Error) => (locale === 'en' ? err.message : null)
  const [ownPhase, setPhase] = useState<Phase>('idle')
  const phase: Phase = paid && ownPhase !== 'working' && ownPhase !== 'sheet' ? 'paid' : ownPhase
  const [payment, setPayment] = useState<OnlinePayment | null>(null)
  const [challenge, setChallenge] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const keyRef = useRef<string | null>(null)

  // Another round or a refund after the payment: there is something to pay again.
  useEffect(() => {
    if (paid !== false || ownPhase !== 'paid') return
    setPhase('idle')
    setPayment(null)
  }, [paid, ownPhase])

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
      setMessage(p.failure_reason === 'card_declined' ? t('status.pay.declined') : null)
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
        setMessage(t('status.pay.unsupported'))
        setPhase('unavailable')
        return
      }
      setChallenge(p.state === 'REQUIRES_ACTION')
      setPhase('sheet')
    } catch (err) {
      await fail(err)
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
      await fail(err)
    }
  }

  async function checkAgain() {
    if (!payment) return
    setPhase('working')
    try {
      settle(await getPayment(config, session, payment.payment, true))
    } catch (err) {
      await fail(err)
    }
  }

  /**
   * The payment service refuses a second payment of an order, also when a later
   * round or a refund left something to pay. Only the bill knows which it is.
   */
  async function alreadyPaid() {
    try {
      const status = await getStatus(session)
      if (status.fully_paid_online || status.submitted) {
        setPhase('paid')
        onPaid?.()
      } else {
        setMessage(t('status.pay.earlier'))
        setPhase('unavailable')
      }
    } catch {
      setMessage(null)
      setPhase('failed')
    }
  }

  async function fail(err: unknown) {
    if (err instanceof PaymentApiError && err.code === 'PAYMENT_NOT_AVAILABLE') {
      setMessage(serverText(err))
      setPhase('unavailable')
      return
    }
    if (err instanceof PaymentApiError && err.code === 'ALREADY_PAID') {
      return alreadyPaid()
    }
    keyRef.current = null
    setMessage(err instanceof Error ? serverText(err) : null)
    setPhase('failed')
  }

  const amount = payment ? `${payment.amount.currency} ${payment.amount.amount}` : ''

  return (
    <section className="mt-6 w-full max-w-xs" aria-label={t('checkout.payment.title')} data-testid="online-payment">
      {phase === 'paid' && (
        <div className="rounded-lg border border-green-600/40 bg-green-50 p-3 text-sm font-medium text-green-800" data-testid="payment-paid">
          {amount ? t('status.pay.paidAmount', { amount }) : t('status.pay.paid')}
        </div>
      )}
      {phase === 'pending' && (
        <div data-testid="payment-pending">
          <p className="text-sm">{t('status.pay.waiting')}</p>
          <button type="button" className="mt-2 w-full rounded-lg border px-4 py-2" data-testid="payment-check" onClick={checkAgain}>
            {t('status.pay.check')}
          </button>
        </div>
      )}
      {phase === 'unavailable' && (
        <p className="text-sm text-muted-foreground" data-testid="payment-unavailable">
          {message ?? t('status.pay.unavailable')}
        </p>
      )}
      {(phase === 'idle' || phase === 'failed' || phase === 'working' || phase === 'sheet') && (
        <>
          {phase === 'failed' && (
            <p className="mb-2 text-sm text-destructive" data-testid="payment-failed">
              {message ?? t('status.pay.failed')} {t('status.pay.retryHint')}
            </p>
          )}
          <button
            type="button"
            className="w-full rounded-lg bg-primary px-4 py-3 font-medium text-primary-foreground disabled:opacity-60"
            data-testid="payment-start"
            disabled={phase === 'working' || phase === 'sheet'}
            onClick={start}
          >
            {t(phase === 'working' ? 'status.pay.processing' : phase === 'failed' ? 'ordering.error.retry' : 'checkout.payment.online')}
          </button>
          <p className="mt-1 text-xs text-muted-foreground">{t('status.pay.orCounter')}</p>
        </>
      )}
      {phase === 'sheet' && <MockPaymentSheet amount={amount} challenge={challenge} onChoose={choose} />}
    </section>
  )
}

export default OnlinePaymentStep
