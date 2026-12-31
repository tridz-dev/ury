import type { CustomerOrder } from './api'

/** Pay Online settles the placed order and the cart it sends first. Offered only for a known amount above zero. */
export function canPayOnline(order: CustomerOrder | null | undefined, cartTotal: number): boolean {
  if (order?.invoice && order.amount_due == null) return false
  return (order?.amount_due ?? 0) + cartTotal > 0
}
