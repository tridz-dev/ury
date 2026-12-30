import { call } from '@ury/core'
import { isPaidAmount } from './prepaid'

/** What was paid online on an open bill, asked of the server now. Throws when it cannot say. */
export async function getPaidOnline(
  invoice: string,
  posProfile: string,
  table: string | null = null
): Promise<number> {
  const res = await call.get<{ message?: { paid_online?: unknown } }>(
    'ury.ury.doctype.ury_order.ury_order.get_payment_totals',
    { invoice, pos_profile: posProfile, table, additionalDiscount: null }
  )
  const paid = res?.message?.paid_online
  if (!isPaidAmount(paid)) throw new Error('paid_online missing')
  return paid
}

const PAGE = 100

async function readOpenBills(status: 'Unbilled' | 'Draft', into: Map<string, number>): Promise<void> {
  for (let start = 0; ; start += PAGE) {
    const res = await call.get<{ message: { data: Array<{ name: string; paid_online?: unknown }>; next: boolean } }>(
      'ury.ury_pos.api.getPosInvoice',
      { status, limit: PAGE, limit_start: start }
    )
    const { data, next } = res.message
    for (const bill of data) {
      if (isPaidAmount(bill.paid_online)) into.set(bill.name, bill.paid_online)
    }
    if (!next || data.length === 0) return
  }
}

/**
 * Money already paid online on each open bill of the branch, by invoice. The server leaves
 * `paid_online` out of a bill it could not check: that bill is not in the map, and is unknown.
 */
export async function getOpenBillsPaidOnline(): Promise<Map<string, number>> {
  const paid = new Map<string, number>()
  await Promise.all([readOpenBills('Unbilled', paid), readOpenBills('Draft', paid)])
  return paid
}
