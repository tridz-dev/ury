import type { CustomerKitchenStatus, OrderStatus } from './api'

export const ORDER_STAGES = ['received', 'preparing', 'ready', 'billed', 'paid'] as const
export type ProgressStage = (typeof ORDER_STAGES)[number]
/** A progress stage, or `cancelled`, which ends the order outside the stepper. */
export type OrderStage = ProgressStage | 'cancelled'

export const STAGE_LABELS: Record<ProgressStage, string> = {
  received: 'Received',
  preparing: 'Preparing',
  ready: 'Ready',
  billed: 'Billed',
  paid: 'Paid',
}

/**
 * Where an order is, from the two server answers: the kitchen status of the
 * session's own order and the session/invoice status. Null while there is no
 * order yet. A cancelled order is final; payment and billing win over kitchen progress.
 */
export function deriveStage(
  kitchen: CustomerKitchenStatus | null,
  status: OrderStatus | null,
): OrderStage | null {
  if (status?.cancelled) return 'cancelled'
  if (!status?.invoice && !kitchen?.invoice) return null
  if (status?.submitted) return 'paid'
  if (status?.billed) return 'billed'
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
