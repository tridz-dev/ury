import { useState } from 'react'
import type { CartEntry } from '../../hooks/useOrderingSession'
import { formatMoney } from '../../lib/cartLine'
import { canPayOnline } from '../../lib/amountDue'
import { dirFor, pageLocale, translate } from '../../i18n'
import type { CustomerOrder, OrderingCapabilities, PaymentRequestResult } from '../../lib/api'

// Local, UI-only concept — `pay_at_counter_enabled` has no backend action of
// its own (see useOrderingSession's payOnline/handleRequestBill: neither
// covers "pay at counter"). Selecting it just means "place the order without
// attempting online payment", so it is tracked here purely to drive the
// picker's selected state, never sent anywhere.
type PaymentMethod = 'online' | 'counter' | 'bill'

export interface CheckoutScreenProps {
  /** Capability flags gating which payment options are offered. */
  capabilities: Pick<
    OrderingCapabilities,
    'customer_payment_enabled' | 'pay_at_counter_enabled' | 'request_bill_enabled'
  >
  /** Cart line items to summarize. */
  cartItems: CartEntry[]
  /** Item count across all cart lines (sum of qty). */
  cartCount: number
  /** Cart total, matching useOrderingSession's cartTotal. */
  cartTotal: number
  /** The order the kitchen already has: it is paid too, and after sending it is all there is. */
  order?: CustomerOrder | null
  /** Asks the server for the order and its amount again. */
  onRefreshOrder?: () => void
  /** Currency shown next to amounts. */
  currency?: string | null
  /** True while an order submission is in flight (from useOrderingSession's submitting). */
  submitting: boolean
  /** True while an online payment request is being created (payingOnline). */
  payingOnline: boolean
  /** True once a bill has already been requested for this order (billRequested). */
  billRequested: boolean
  /** Result of a created payment request, if any (paymentRequest). */
  paymentRequest: PaymentRequestResult | null
  /** Why the last order attempt failed, if it did. */
  error?: string | null
  /** Places the order — mirrors useOrderingSession's submitCart. */
  onSubmitCart: () => void
  /** Starts online payment — mirrors useOrderingSession's payOnline. */
  onPayOnline: () => void
  /** Requests the bill — mirrors useOrderingSession's handleRequestBill. */
  onRequestBill: () => void
}

/**
 * Controlled checkout screen: order summary + payment method picker. Mirrors
 * the inline Pay Online / Request Bill wiring in MobileQRLayout.tsx, but
 * takes everything as props instead of calling useOrderingSession directly
 * so it can be reused across layout shells.
 *
 * When no payment capability is enabled at all (gateway disabled), the
 * picker renders nothing and "Place Order" simply submits the cart — the
 * pure "pay/settle at counter later" path the plan requires.
 */
function CheckoutScreen({
  capabilities,
  cartItems,
  cartCount,
  cartTotal,
  order,
  onRefreshOrder,
  currency,
  submitting,
  payingOnline,
  billRequested,
  paymentRequest,
  error,
  onSubmitCart,
  onPayOnline,
  onRequestBill,
}: CheckoutScreenProps) {
  const showPayOnline = capabilities.customer_payment_enabled
  const showPayAtCounter = capabilities.pay_at_counter_enabled
  const showRequestBill = capabilities.request_bill_enabled
  const hasAnyPaymentOption = showPayOnline || showPayAtCounter || showRequestBill

  // "Pay at Counter" is purely informational — selecting it doesn't call
  // anything, it just reflects the customer's choice not to pay online.
  // Defaults to counter when offered, otherwise no method is pre-selected.
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod | null>(
    showPayAtCounter ? 'counter' : null,
  )

  const locale = pageLocale()
  const placed = order?.invoice ? order : null
  const canPay = canPayOnline(order, cartTotal)

  return (
    <div className="mx-4 mt-4">
      {placed && (
        <section className="mb-4 rounded-lg border p-3" dir={dirFor(locale)}>
          <h2 className="mb-2 text-sm font-medium text-muted-foreground">{translate(locale, 'checkout.placed.title')}</h2>
          <ul className="space-y-1 text-sm">
            {placed.items.map((row, idx) => (
              <li key={`${row.item_code}-${idx}`} className="flex justify-between">
                <span>
                  {row.item_name} × {row.qty}
                </span>
                <bdi>{formatMoney(row.amount, currency)}</bdi>
              </li>
            ))}
          </ul>
          <div className="mt-2 border-t pt-2 text-sm font-semibold">
            {placed.amount_due == null ? (
              <div role="status" className="flex items-center justify-between gap-2">
                <span>{translate(locale, 'checkout.placed.unknown')}</span>
                {onRefreshOrder && (
                  <button type="button" onClick={onRefreshOrder} className="rounded-md border px-3 py-2 font-medium">
                    {translate(locale, 'ordering.error.retry')}
                  </button>
                )}
              </div>
            ) : (
              <div className="flex justify-between">
                <span>{translate(locale, 'checkout.placed.due')}</span>
                <bdi>{formatMoney(placed.amount_due, currency)}</bdi>
              </div>
            )}
          </div>
        </section>
      )}

      {(cartItems.length > 0 || !placed) && (
      <section className="rounded-lg border p-3">
        <h2 className="mb-2 text-sm font-medium text-muted-foreground">Order Summary</h2>
        <ul className="space-y-1 text-sm">
          {cartItems.map((entry) => (
            <li key={entry.key ?? entry.item.item} className="flex justify-between">
              <span>
                {entry.item.item_name} × {entry.qty}
              </span>
              <bdi>{formatMoney(entry.qty * (entry.unitPrice ?? entry.item.rate), currency)}</bdi>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex justify-between border-t pt-2 text-sm font-semibold">
          <span>
            {cartCount} item{cartCount > 1 ? 's' : ''}
          </span>
          <bdi>{formatMoney(cartTotal, currency)}</bdi>
        </div>
      </section>
      )}

      {hasAnyPaymentOption && (
        <section className="mt-4 rounded-lg border p-3">
          <h2 className="mb-2 text-sm font-medium text-muted-foreground">Payment Method</h2>
          <div className="space-y-2">
            {showPayOnline && (
              <button
                type="button"
                onClick={() => setSelectedMethod('online')}
                className={`w-full rounded-md border py-2 text-sm font-medium ${
                  selectedMethod === 'online' ? 'border-primary bg-primary/10' : ''
                }`}
              >
                Pay Online
              </button>
            )}
            {showPayAtCounter && (
              <button
                type="button"
                onClick={() => setSelectedMethod('counter')}
                className={`w-full rounded-md border py-2 text-sm font-medium ${
                  selectedMethod === 'counter' ? 'border-primary bg-primary/10' : ''
                }`}
              >
                Pay at Counter
              </button>
            )}
            {showRequestBill && (
              <button
                type="button"
                disabled={billRequested}
                onClick={() => {
                  setSelectedMethod('bill')
                  onRequestBill()
                }}
                className={`w-full rounded-md border py-2 text-sm font-medium disabled:opacity-50 ${
                  selectedMethod === 'bill' ? 'border-primary bg-primary/10' : ''
                }`}
              >
                {billRequested ? 'Bill requested — staff notified' : 'Request Bill'}
              </button>
            )}
          </div>
          {paymentRequest && !paymentRequest.payment_url && (
            <p className="mt-2 text-xs text-muted-foreground">
              Payment request created ({paymentRequest.amount} {paymentRequest.currency}) — a staff
              member will assist with payment.
            </p>
          )}
        </section>
      )}

      {error && (
        <div className="mt-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</div>
      )}

      <div className="mt-4">
        {showPayOnline && selectedMethod === 'online' ? (
          <button
            type="button"
            onClick={onPayOnline}
            disabled={submitting || payingOnline || !canPay}
            className="w-full rounded-md bg-primary py-3 font-medium text-primary-foreground disabled:opacity-50"
          >
            {payingOnline ? 'Starting payment…' : 'Pay Online'}
          </button>
        ) : (
          <button
            type="button"
            onClick={onSubmitCart}
            disabled={submitting || cartItems.length === 0}
            className="w-full rounded-md bg-primary py-3 font-medium text-primary-foreground disabled:opacity-50"
          >
            {submitting ? 'Placing order…' : 'Place Order'}
          </button>
        )}
      </div>
    </div>
  )
}

export default CheckoutScreen
