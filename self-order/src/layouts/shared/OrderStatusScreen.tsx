import type { ReactNode } from 'react'
import type { CustomerOrder, OrderStatus } from '../../lib/api'
import { ORDER_STAGES, type OrderStage } from '../../lib/orderStage'
import { formatMoney } from '../../lib/cartLine'
import type { ReceivedNotice } from '../../hooks/useOrderingSession'
import { useI18n, type MessageKey } from '../../i18n'

interface OrderStatusScreenProps {
  status: OrderStatus | null
  isPickup: boolean
  pickupCode?: string | null
  /** The order is shown because it arrived although its reply was lost. */
  receivedNotice?: ReceivedNotice | null
  canAddMore: boolean
  onAddMore: () => void
  onDone?: () => void
  /**
   * Portal orders only: live progress for the stepper. `stage` null means the
   * order has not been read back yet. Without this prop the screen is the
   * plain QR confirmation it always was.
   */
  tracking?: { stage: OrderStage | null; error?: string | null }
  /** The placed order, for the total and for a fee the server reported. */
  order?: CustomerOrder | null
  /** Start a new order (reorder) after this one. */
  onNewOrder?: () => void
  /** Portal only: currency code to show next to amounts, and the order type label. */
  currency?: string | null
  orderType?: string | null
  /** Portal with a verified phone: entry points to the account screens. */
  onMyOrders?: () => void
  onSavedAddresses?: () => void
  /** Portal only: the online payment step, when the server offers it. */
  paymentSlot?: ReactNode
}

/** Texts for the values the server sends; anything else is shown as it came. */
const VALUE_TEXTS: Record<string, MessageKey> = {
  Delivery: 'status.type.delivery',
  'Take Away': 'status.type.takeAway',
  'Dine In': 'status.type.dineIn',
  Bill: 'status.request.bill',
  Assistance: 'status.request.assistance',
  Open: 'status.request.open',
  Acknowledged: 'status.request.acknowledged',
}

/**
 * Post-submit confirmation/status screen. The stepper stages come from the
 * server (kitchen status plus invoice state); nothing is guessed client-side.
 */
function OrderStatusScreen({
  status,
  isPickup,
  pickupCode,
  receivedNotice,
  canAddMore,
  onAddMore,
  onDone,
  tracking,
  order,
  onNewOrder,
  currency,
  orderType,
  onMyOrders,
  onSavedAddresses,
  paymentSlot,
}: OrderStatusScreenProps) {
  const { t, dir, locale } = useI18n()
  const valueText = (value: string) => (value in VALUE_TEXTS ? t(VALUE_TEXTS[value]) : value)
  const openRequests = status?.open_requests ?? []
  // Portal (tracked) orders show the currency; table orders keep bare numbers.
  // <bdi>: "25 AED" keeps its order on a right-to-left page.
  const money = (n: number) => <bdi>{tracking ? formatMoney(n, currency) : String(n)}</bdi>
  const cancelled = tracking?.stage === 'cancelled'
  // A closed order is past the last step: every step is done, none is current.
  const currentIndex =
    tracking?.stage === 'paid'
      ? ORDER_STAGES.length
      : tracking?.stage && tracking.stage !== 'cancelled'
        ? ORDER_STAGES.indexOf(tracking.stage)
        : -1
  // The minimum order is shown where the portal checkout applies it: delivery.
  const isDelivery = (orderType ?? order?.order_type) === 'Delivery'

  return (
    <div className="flex min-h-screen flex-col items-center px-4 py-8 text-center" dir={dir} lang={locale}>
      {cancelled ? (
        <>
          <h1 className="text-xl font-semibold" data-testid="status-heading">{t('status.cancelledTitle')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('status.cancelledHint')}
          </p>
        </>
      ) : (
        <>
          <h1 className="text-xl font-semibold" data-testid="status-heading">{t('status.title')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('status.subtitle')}
          </p>
        </>
      )}

      {receivedNotice && (
        <p className="mt-4 w-full max-w-xs rounded-md bg-muted p-3 text-sm" role="status" data-testid="received-notice">
          {t('status.received')}
          {receivedNotice === 'cart-kept' && ` ${t('status.receivedCartKept')}`}
        </p>
      )}

      {((isPickup && pickupCode) || (tracking && (pickupCode || order?.invoice))) && (
        <div className="mt-6 w-full max-w-xs rounded-lg border bg-muted p-4" data-testid="order-code">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">
            {t(isPickup ? 'status.pickupCode' : 'status.orderCode')}
          </div>
          <div className="mt-1 text-3xl font-bold"><bdi>{pickupCode ?? order?.invoice}</bdi></div>
        </div>
      )}

      {!cancelled && paymentSlot}

      {tracking && cancelled && (
        <div
          className="mt-6 w-full max-w-xs rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm font-medium text-destructive"
          role="status"
          data-testid="status-cancelled"
        >
          {t('status.cancelled')}
        </div>
      )}

      {tracking && !cancelled && (
        <section className="mt-6 w-full max-w-xs text-start" aria-label={t('status.progress')}>
          <ol className="space-y-3">
            {ORDER_STAGES.map((stage, index) => {
              const reached = index <= currentIndex
              const current = index === currentIndex
              return (
                <li
                  key={stage}
                  data-stage={stage}
                  data-state={current ? 'current' : reached ? 'done' : 'todo'}
                  aria-current={current ? 'step' : undefined}
                  className="flex items-center gap-3"
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${
                      reached ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground'
                    }`}
                  >
                    {reached && !current ? '✓' : index + 1}
                  </span>
                  <span className={current ? 'font-semibold' : reached ? '' : 'text-muted-foreground'}>
                    {t(`status.stage.${stage}`)}
                  </span>
                </li>
              )
            })}
          </ol>
          {tracking.error && (
            <p className="mt-3 text-xs text-muted-foreground" role="status">
              {/* The reason comes in English only. */}
              {t('status.refreshError')} {locale === 'en' && tracking.error}
            </p>
          )}
          <p className="mt-4 rounded-md bg-muted p-2 text-center text-xs text-muted-foreground" data-testid="points-note">
            {t('status.points')}
          </p>
        </section>
      )}

      {order && order.items.length > 0 && (
        <section className="mt-6 w-full max-w-xs space-y-1 text-start text-sm">
          {tracking && (orderType ?? order.order_type) && (
            <div className="flex justify-between text-xs text-muted-foreground" data-testid="status-type">
              <span>{t('status.orderType')}</span>
              <span>{valueText((orderType ?? order.order_type)!)}</span>
            </div>
          )}
          {tracking && (
            <ul className="space-y-1 pb-1" data-testid="status-items">
              {order.items.map((line, i) => (
                <li key={`${line.item_code}-${i}`} className="flex justify-between gap-2">
                  <span>
                    <bdi>{line.qty} x</bdi> <bdi>{line.item_name}</bdi>
                  </span>
                  <span>{money(line.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          {!!order.charges_total && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('checkout.summary.delivery')}</span>
              <span>{money(order.charges_total)}</span>
            </div>
          )}
          {!!order.min_total && (!tracking || isDelivery) && (
            <div className="flex justify-between text-xs text-muted-foreground" data-testid="status-min">
              <span>{t('checkout.summary.min')}</span>
              <span>{money(order.min_total)}</span>
            </div>
          )}
          <div className="flex justify-between border-t pt-1 font-semibold">
            <span>{t('checkout.summary.total')}</span>
            <span>
              {money(order.grand_total)}
            </span>
          </div>
        </section>
      )}

      <div className="mt-6 w-full max-w-xs space-y-2 text-start text-sm">
        {!tracking && status?.submitted !== undefined && (
          <div className="flex justify-between rounded-md border p-2">
            <span className="text-muted-foreground">{t('status.submittedLabel')}</span>
            <span className="font-medium">{t(status.submitted ? 'status.submitted' : 'status.pending')}</span>
          </div>
        )}
        {!tracking && status?.billed !== undefined && (
          <div className="flex justify-between rounded-md border p-2">
            <span className="text-muted-foreground">{t('status.billLabel')}</span>
            <span className="font-medium">{t(status.billed ? 'status.billed' : 'status.notBilled')}</span>
          </div>
        )}
        {openRequests.length > 0 && (
          <div className="rounded-md border p-2">
            <div className="mb-1 text-muted-foreground">{t('status.requests')}</div>
            <ul className="space-y-1">
              {openRequests.map((request) => (
                <li key={request.name} className="flex justify-between">
                  <span>{valueText(request.request_type)}</span>
                  <span className="font-medium">{valueText(request.status)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="mt-8 flex w-full max-w-xs flex-col gap-2">
        {canAddMore && !cancelled && (
          <button
            onClick={onAddMore}
            className="w-full rounded-md bg-primary py-3 font-medium text-primary-foreground"
          >
            {t('status.addMore')}
          </button>
        )}
        {onMyOrders && (
          <button onClick={onMyOrders} className="w-full rounded-md border py-3 font-medium">
            {t('checkout.my_orders')}
          </button>
        )}
        {onSavedAddresses && (
          <button onClick={onSavedAddresses} className="w-full rounded-md border py-3 font-medium">
            {t('checkout.saved_addresses')}
          </button>
        )}
        {onNewOrder && (
          <button onClick={onNewOrder} className="w-full rounded-md border py-3 font-medium">
            {t('status.orderAgain')}
          </button>
        )}
        {onDone && (
          <button onClick={onDone} className="w-full rounded-md border py-3 font-medium">
            {t('status.done')}
          </button>
        )}
      </div>
    </div>
  )
}

export default OrderStatusScreen
