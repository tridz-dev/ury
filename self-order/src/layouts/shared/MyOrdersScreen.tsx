import { useCallback, useEffect, useRef, useState } from 'react'
import type { PortalOtp } from '../../lib/api'
import { cancelMyOrder, listMyOrders, reorderPayload } from '../../lib/account'
import { mapAccountError } from '../../lib/accountErrors'
import type { MyOrder, ReorderPayload } from '../../lib/accountTypes'
import type { ReorderResult } from '../../lib/reorder'
import { useI18n } from '../../i18n'
import type { VerifiedAccount } from './AccountGate'

interface Props {
  otp: PortalOtp
  verified: VerifiedAccount
  currency?: string | null
  /** The token was refused: the layout forgets it and the gate asks again. */
  onExpired: () => void
  /** Put the payload in the cart; returns what was added and what was not available. */
  onReorder: (payload: ReorderPayload) => ReorderResult
  onViewCart: () => void
  /** An order a one-tap link opened: shown first and marked. */
  highlight?: string | null
}

interface Notice {
  order: string
  tone: 'ok' | 'error'
  text: string
  unavailable?: string[]
  viewCart?: boolean
}

const when = (s: string) => (s || '').replace('T', ' ').slice(0, 16)

function MyOrdersScreen({ otp, verified, currency, onExpired, onReorder, onViewCart, highlight }: Props) {
  const { t, value, message } = useI18n()
  const [orders, setOrders] = useState<MyOrder[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const alive = useRef(true)
  const account = otp.account

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const res = await listMyOrders<{ orders?: MyOrder[] }>(otp, verified.phone, verified.token)
      if (alive.current) setOrders(res?.orders ?? [])
    } catch (err) {
      const mapped = mapAccountError(err)
      if (!alive.current) return
      if (mapped.kind === 'auth') onExpired()
      else setLoadError(message(mapped.message) ?? t('error.generic'))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otp, verified.phone, verified.token])

  useEffect(() => {
    load()
  }, [load])

  async function reorder(order: MyOrder) {
    if (busy) return
    setBusy(order.order)
    setNotice(null)
    try {
      const payload = await reorderPayload<ReorderPayload>(otp, verified.phone, verified.token, order.order)
      const result = onReorder(payload)
      if (result.added === 0) {
        setNotice({
          order: order.order,
          tone: 'error',
          text: t('orders.noneAvailable'),
          unavailable: result.unavailable,
        })
      } else {
        setNotice({
          order: order.order,
          tone: 'ok',
          text: t('orders.added', { n: result.added }),
          unavailable: result.unavailable,
          viewCart: true,
        })
      }
    } catch (err) {
      const mapped = mapAccountError(err)
      if (mapped.kind === 'auth') onExpired()
      else setNotice({ order: order.order, tone: 'error', text: message(mapped.message) ?? t('error.generic') })
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  async function cancel(order: MyOrder) {
    if (busy) return
    setBusy(order.order)
    setNotice(null)
    try {
      await cancelMyOrder(otp, verified.phone, verified.token, order.order)
      setConfirming(null)
      setNotice({ order: order.order, tone: 'ok', text: t('orders.cancelDone') })
      await load()
    } catch (err) {
      const mapped = mapAccountError(err)
      setConfirming(null)
      if (mapped.kind === 'auth') onExpired()
      else {
        setNotice({
          order: order.order,
          tone: 'error',
          text:
            mapped.kind === 'refused'
              ? t('orders.cancelRefused')
              : message(mapped.message) ?? t('error.generic'),
        })
        if (mapped.kind === 'refused') await load()
      }
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  if (loadError) {
    return (
      <div className="space-y-3 rounded-lg border p-3 text-sm" data-testid="orders-error">
        <p role="alert" className="text-destructive">
          {loadError}
        </p>
        <button className="rounded-md border px-3 py-2 font-medium" onClick={load}>
          {t('ordering.error.retry')}
        </button>
      </div>
    )
  }
  if (!orders) return <p className="py-8 text-center text-sm text-muted-foreground">{t('orders.loading')}</p>
  if (orders.length === 0) {
    return (
      <p className="rounded-lg border p-4 text-center text-sm text-muted-foreground" data-testid="orders-empty">
        {t('orders.empty')}
      </p>
    )
  }

  return (
    <ul className="space-y-3" data-testid="orders-list">
      {(highlight ? [...orders].sort((a, b) => Number(b.order === highlight) - Number(a.order === highlight)) : orders).map((o) => {
        const cur = o.currency || currency
        const note = notice && notice.order === o.order ? notice : null
        const marked = !!highlight && o.order === highlight
        return (
          <li
            key={o.order}
            className={`space-y-2 rounded-lg border p-3 text-sm${marked ? ' border-primary ring-2 ring-primary/40' : ''}`}
            data-testid="order-row"
            aria-current={marked ? 'true' : undefined}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-semibold" dir="ltr">
                  {o.order}
                </div>
                <div className="text-xs text-muted-foreground">
                  <span dir="ltr">{when(o.placed_at)}</span>
                  {o.order_type ? ` · ${value(o.order_type)}` : ''}
                </div>
              </div>
              <span
                className="shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium"
                data-testid="order-status"
                data-status={o.status}
              >
                {value(o.status, o.status_label || o.status)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span data-testid="order-total">
                <bdi>{o.total != null ? (cur ? `${o.total} ${cur}` : String(o.total)) : ''}</bdi>
              </span>
              {o.points_earned != null && (
                <span className="text-xs text-muted-foreground" data-testid="order-points">
                  +{t('orders.points', { n: o.points_earned })}
                </span>
              )}
            </div>

            {confirming === o.order ? (
              <div className="space-y-2 rounded-md bg-muted p-2" role="group" aria-label={t('orders.cancelConfirm')} data-testid="cancel-confirm">
                <p className="font-medium">{t('orders.cancelQuestion')}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    className="rounded-md bg-destructive px-3 py-2 font-medium text-destructive-foreground disabled:opacity-50"
                    disabled={busy === o.order}
                    onClick={() => cancel(o)}
                  >
                    {busy === o.order ? t('orders.cancelling') : t('orders.cancelYes')}
                  </button>
                  <button
                    className="rounded-md border px-3 py-2 font-medium"
                    disabled={busy === o.order}
                    onClick={() => setConfirming(null)}
                  >
                    {t('orders.keep')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {account?.reorder && o.status !== 'cancelled' && (
                  <button
                    className="rounded-md border px-3 py-2 font-medium disabled:opacity-50"
                    disabled={!!busy}
                    onClick={() => reorder(o)}
                  >
                    {busy === o.order ? t('orders.adding') : t('orders.reorder')}
                  </button>
                )}
                {account?.cancel && o.can_cancel && (
                  <button
                    className="rounded-md border border-destructive px-3 py-2 font-medium text-destructive disabled:opacity-50"
                    disabled={!!busy}
                    onClick={() => {
                      setNotice(null)
                      setConfirming(o.order)
                    }}
                  >
                    {t('orders.cancel')}
                  </button>
                )}
              </div>
            )}

            {note && (
              <div
                role={note.tone === 'error' ? 'alert' : 'status'}
                className={`rounded-md p-2 text-xs ${note.tone === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-muted'}`}
                data-testid="order-notice"
              >
                <p>{note.text}</p>
                {note.unavailable && note.unavailable.length > 0 && (
                  <p className="mt-1" data-testid="reorder-unavailable">
                    {t('orders.unavailable', { items: note.unavailable.join(', ') })}
                  </p>
                )}
                {note.viewCart && (
                  <button className="mt-2 rounded-md bg-primary px-3 py-2 font-medium text-primary-foreground" onClick={onViewCart}>
                    {t('orders.viewCart')}
                  </button>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export default MyOrdersScreen
