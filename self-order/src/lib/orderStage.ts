import type { CustomerKitchenStatus, OrderStatus } from './api'

export const ORDER_STAGES = ['received', 'preparing', 'ready'] as const
export type ProgressStage = (typeof ORDER_STAGES)[number]
/**
 * A progress stage, or one of the two ends of an order outside the stepper:
 * `paid` (the restaurant closed the bill) and `cancelled`. An online payment
 * is not `paid`: the order still has to be prepared and followed.
 */
export type OrderStage = ProgressStage | 'paid' | 'cancelled'

export const STAGE_LABELS: Record<ProgressStage, string> = {
  received: 'Received',
  preparing: 'Preparing',
  ready: 'Ready',
}

/**
 * Where an order is, from the two server answers: the kitchen status of the
 * session's own order and the session/invoice status. Null while there is no
 * order yet. A cancelled or closed order is final. A printed bill is no progress
 * step: the kitchen may still be busy with the order.
 */
export function deriveStage(
  kitchen: CustomerKitchenStatus | null,
  status: OrderStatus | null,
): OrderStage | null {
  if (status?.cancelled) return 'cancelled'
  if (!status?.invoice && !kitchen?.invoice) return null
  if (status?.submitted) return 'paid'
  switch (kitchen?.stage) {
    case 'IN_PREPARATION':
      return 'preparing'
    case 'READY':
    case 'SERVED':
      return 'ready'
    default:
      return 'received'
  }
}

export function isTerminal(stage: OrderStage | null): boolean {
  return stage === 'paid' || stage === 'cancelled'
}
