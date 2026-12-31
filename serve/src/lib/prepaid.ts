/** Removes floating point noise. No currency uses more than 3 decimals. */
const roundMoney = (value: number) => Math.round(value * 1000) / 1000

/**
 * What is still to be paid on a bill once money already received online is taken into account.
 * - `unknown`: it could not be checked. Never treat this as "nothing was paid online".
 * - `none`: nothing was paid online; the whole amount is due.
 * - `part`: some was paid online; the rest is due.
 * - `covered`: all of it was paid online; nothing is due.
 * - `over`: more was paid online than the bill now asks for; a refund is due.
 */
export type BillDue =
  | { state: 'unknown'; paidOnline: null; toCollect: null; toRefund: 0 }
  | { state: 'none' | 'part' | 'covered' | 'over'; paidOnline: number; toCollect: number; toRefund: number }

export const isPaidAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

/** `payable` is the bill before the online payment; the online payment comes off it here and nowhere else. */
export function billDue(payable: number, paidOnline: number | null | undefined): BillDue {
  if (!isPaidAmount(paidOnline)) return { state: 'unknown', paidOnline: null, toCollect: null, toRefund: 0 }
  const paid = roundMoney(paidOnline)
  const left = roundMoney(payable - paid)
  if (paid <= 0) return { state: 'none', paidOnline: 0, toCollect: payable, toRefund: 0 }
  if (left > 0) return { state: 'part', paidOnline: paid, toCollect: left, toRefund: 0 }
  if (left < 0) return { state: 'over', paidOnline: paid, toCollect: 0, toRefund: -left }
  return { state: 'covered', paidOnline: paid, toCollect: 0, toRefund: 0 }
}

export interface BillAmounts {
  rounded_total?: number | null
  grand_total?: number | null
  redeem_loyalty_points?: number | null
  loyalty_amount?: number | null
  custom_merged_pos_invoice?: string | null
  custom_merged_total?: number | null
}

/** `rounded_total` (0 when rounding is off, then `grand_total`), less the loyalty points used on this bill. */
function ownAmount(bill: BillAmounts): number {
  const total = Number(bill.rounded_total) || Number(bill.grand_total) || 0
  const points = bill.redeem_loyalty_points ? Number(bill.loyalty_amount) || 0 : 0
  return Math.max(total - points, 0)
}

/**
 * What a bill asks for before online payments, with the bill merged into it. Same as the server's `payable`.
 * `custom_merged_total` does not know the points used on the other bill, so pass that bill when it is at hand.
 */
export function billPayable(bill: BillAmounts, partner?: BillAmounts): number {
  if (!bill.custom_merged_pos_invoice) return roundMoney(ownAmount(bill))
  return roundMoney(ownAmount(bill) + (partner ? ownAmount(partner) : Number(bill.custom_merged_total) || 0))
}

/** One open bill. `paidOnline` is undefined while it is being checked and null when it could not be checked. */
export interface OpenBill {
  payable: number
  paidOnline: number | null | undefined
}

export interface TableDue {
  state: BillDue['state'] | 'checking'
  /** Still to be paid over all bills. A bill that is not checked counts in full. */
  toCollect: number
  toRefund: number
}

/** All open bills of a table as one. It is paid only when every one of them is. */
export function tableDue(bills: OpenBill[]): TableDue {
  const dues = bills.map((bill) => billDue(bill.payable, bill.paidOnline))
  const toCollect = roundMoney(dues.reduce((sum, due, i) => sum + (due.toCollect ?? bills[i].payable), 0))
  const toRefund = roundMoney(dues.reduce((sum, due) => sum + due.toRefund, 0))
  const paid = dues.some((due) => due.state !== 'none')
  let state: TableDue['state'] = 'none'
  if (bills.some((bill) => bill.paidOnline === undefined)) state = 'checking'
  else if (dues.some((due) => due.state === 'unknown')) state = 'unknown'
  else if (paid && toCollect > 0) state = 'part'
  else if (toRefund > 0) state = 'over'
  else if (paid) state = 'covered'
  return { state, toCollect, toRefund }
}
