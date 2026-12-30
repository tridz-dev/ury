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

/**
 * What a bill asks for before online payments: `rounded_total` (0 when rounding is off, then
 * `grand_total`), less loyalty points used, plus the bill merged into it. Same as the server's `payable`.
 */
export function billPayable(bill: {
  rounded_total?: number | null
  grand_total?: number | null
  custom_merged_total?: number | null
  redeem_loyalty_points?: number | null
  loyalty_amount?: number | null
}): number {
  const total = Number(bill.rounded_total) || Number(bill.grand_total) || 0
  const points = bill.redeem_loyalty_points ? Number(bill.loyalty_amount) || 0 : 0
  return roundMoney(Math.max(total - points, 0) + (Number(bill.custom_merged_total) || 0))
}
