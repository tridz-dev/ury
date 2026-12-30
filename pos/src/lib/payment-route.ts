/** Pattern of the payment page. It sits under `/orders`, so the shift gate covers it. */
export const PAYMENT_ROUTE = '/orders/:invoice/pay';

export const paymentPath = (invoice: string) => `/orders/${encodeURIComponent(invoice)}/pay`;

/** Optional router state for `navigate(paymentPath(name), { state })`. The page works without it, for example after a reload. */
export interface PaymentRouteState {
  /** Where the cashier came from: decides the second button after payment. */
  from?: '/register' | '/orders' | '/tables';
  /** `items_not_sent_to_kitchen` from saving the order: shown until dismissed. */
  notSentToKitchen?: string[];
}
