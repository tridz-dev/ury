/** Pattern of the payment page. It sits under `/orders`, so the shift gate covers it. */
export const PAYMENT_ROUTE = '/orders/:invoice/pay';

export const paymentPath = (invoice: string) => `/orders/${encodeURIComponent(invoice)}/pay`;

/** Optional router state for `navigate(paymentPath(name), { state })`. The page works without it, for example after a reload. */
/**
 * The orders screen with this bill selected. The tab follows the bill as it is now: a table bill is under Unbilled until
 * it is printed, then under Draft.
 */
export function ordersPath(invoice: string, bill?: { restaurant_table?: string | null; invoice_printed?: number | string } | null): string {
  const params = new URLSearchParams({ order: invoice });
  if (bill) params.set('status', bill.restaurant_table && String(bill.invoice_printed) === '0' ? 'Unbilled' : 'Draft');
  return `/orders?${params}`;
}

export interface PaymentRouteState {
  /** Where the cashier came from: decides the second button after payment. */
  from?: '/register' | '/orders' | '/tables';
  /** `items_not_sent_to_kitchen` from saving the order: shown until dismissed. */
  notSentToKitchen?: string[];
}
