import type { ReactNode } from 'react'
import type { CustomerOrder, OrderStatus } from '../../lib/api'
import { ORDER_STAGES, STAGE_LABELS, type OrderStage } from '../../lib/orderStage'
import { formatMoney } from '../../lib/cartLine'
import type { ReceivedNotice } from '../../hooks/useOrderingSession'
import { useI18n } from '../../i18n'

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
  const { t } = useI18n()
  const openRequests = status?.open_requests ?? []
  // Portal (tracked) orders show the currency; table orders keep bare numbers.
  const money = (n: number) => (tracking ? formatMoney(n, currency) : String(n))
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
    <div className="flex min-h-screen flex-col items-center px-4 py-8 text-center">
      {cancelled ? (
        <>
          <h1 className="text-xl font-semibold" data-testid="status-heading">Order cancelled</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            This order has been cancelled and will not be prepared. Nothing is charged for it.
          </p>
        </>
      ) : (
        <>
          <h1 className="text-xl font-semibold" data-testid="status-heading">Order confirmed</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Thanks — your order has been sent to the restaurant.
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
            {isPickup ? 'Pickup code' : 'Order code'}
          </div>
          <div className="mt-1 text-3xl font-bold">{pickupCode ?? order?.invoice}</div>
        </div>
      )}

      {!cancelled && paymentSlot}

      {tracking && cancelled && (
        <div
          className="mt-6 w-full max-w-xs rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm font-medium text-destructive"
          role="status"
          data-testid="status-cancelled"
        >
          Cancelled
        </div>
      )}

      {tracking && !cancelled && (
        <section className="mt-6 w-full max-w-xs text-start" aria-label="Order progress">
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
                    {STAGE_LABELS[stage]}
                  </span>
                </li>
              )
            })}
          </ol>
          {tracking.error && (
            <p className="mt-3 text-xs text-muted-foreground" role="status">
              Could not refresh the status. {tracking.error}
            </p>
          )}
          <p className="mt-4 rounded-md bg-muted p-2 text-center text-xs text-muted-foreground" data-testid="points-note">
            Points are added when your order is completed.
          </p>
        </section>
      )}

      {order && order.items.length > 0 && (
        <section className="mt-6 w-full max-w-xs space-y-1 text-start text-sm">
          {tracking && (orderType ?? order.order_type) && (
            <div className="flex justify-between text-xs text-muted-foreground" data-testid="status-type">
              <span>Order type</span>
              <span>{orderType ?? order.order_type}</span>
            </div>
          )}
          {tracking && (
            <ul className="space-y-1 pb-1" data-testid="status-items">
              {order.items.map((line, i) => (
                <li key={`${line.item_code}-${i}`} className="flex justify-between gap-2">
                  <span>
                    {line.qty} x {line.item_name}
                  </span>
                  <span>{money(line.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          {!!order.charges_total && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Delivery fee</span>
              <span>{money(order.charges_total)}</span>
            </div>
          )}
          {!!order.min_total && (!tracking || isDelivery) && (
            <div className="flex justify-between text-xs text-muted-foreground" data-testid="status-min">
              <span>Minimum order</span>
              <span>{money(order.min_total)}</span>
            </div>
          )}
          <div className="flex justify-between border-t pt-1 font-semibold">
            <span>Total</span>
            <span>
              {money(order.grand_total)}
            </span>
          </div>
        </section>
      )}

      <div className="mt-6 w-full max-w-xs space-y-2 text-left text-sm">
        {!tracking && status?.submitted !== undefined && (
          <div className="flex justify-between rounded-md border p-2">
            <span className="text-muted-foreground">Order status</span>
            <span className="font-medium">{status.submitted ? 'Submitted' : 'Pending'}</span>
          </div>
        )}
        {!tracking && status?.billed !== undefined && (
          <div className="flex justify-between rounded-md border p-2">
            <span className="text-muted-foreground">Bill status</span>
            <span className="font-medium">{status.billed ? 'Billed' : 'Not billed yet'}</span>
          </div>
        )}
        {openRequests.length > 0 && (
          <div className="rounded-md border p-2">
            <div className="mb-1 text-muted-foreground">Open service requests</div>
            <ul className="space-y-1">
              {openRequests.map((request) => (
                <li key={request.name} className="flex justify-between">
                  <span>{request.request_type}</span>
                  <span className="font-medium">{request.status}</span>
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
            Add more items
          </button>
        )}
        {onMyOrders && (
          <button onClick={onMyOrders} className="w-full rounded-md border py-3 font-medium">
            My orders
          </button>
        )}
        {onSavedAddresses && (
          <button onClick={onSavedAddresses} className="w-full rounded-md border py-3 font-medium">
            Saved addresses
          </button>
        )}
        {onNewOrder && (
          <button onClick={onNewOrder} className="w-full rounded-md border py-3 font-medium">
            Order again
          </button>
        )}
        {onDone && (
          <button onClick={onDone} className="w-full rounded-md border py-3 font-medium">
            Done
          </button>
        )}
      </div>
    </div>
  )
}

export default OrderStatusScreen
