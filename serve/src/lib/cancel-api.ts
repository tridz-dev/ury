import { call } from '@ury/core'
import { SEND_LIMIT_MS, withTimeLimit } from './time-limit'

export async function canCancelOrder(): Promise<boolean> {
  try {
    const res = await call.get('ury.ury.api.button_permission.cancel_check')
    const value = res?.message ?? res
    return Boolean(value)
  } catch {
    return false
  }
}

/** Cancels the bill. Returns what was paid online and now has to be refunded by a manager, 0 for none. */
export async function cancelOrder(invoiceId: string, reason: string): Promise<number> {
  const response = (await withTimeLimit(
    call.post('ury.ury.doctype.ury_order.ury_order.cancel_order', { invoice_id: invoiceId, reason }),
    SEND_LIMIT_MS
  )) as { message?: { refund_due?: number } | null } | undefined
  return Number(response?.message?.refund_due) || 0
}
