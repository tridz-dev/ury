import { getPaymentTotals, type DiscountType, type PaymentTotals } from './payment-api';
import { t } from '../i18n';

/** Removes floating point noise. No currency uses more than 3 decimals. */
export const roundMoney = (value: number) => Math.round(value * 1000) / 1000;

/**
 * What a bill needs from the cashier once money already received online is taken into account.
 * - `none`: nothing was paid online; collect the whole amount.
 * - `part`: some was paid online; collect the rest.
 * - `covered`: all of it was paid online; close the bill without collecting.
 * - `over`: more was paid online than the bill now asks for; a refund is needed first.
 */
export type PrepaidState = 'none' | 'part' | 'covered' | 'over';

export interface Prepaid {
  state: PrepaidState;
  paidOnline: number;
  /** What the cashier collects now. */
  toCollect: number;
  /** What was paid online above the bill. */
  toRefund: number;
}

/** `payable` is the bill before the online payment, so the online payment comes off it here and nowhere else. */
export function prepaidOf(totals: Pick<PaymentTotals, 'payable' | 'paid_online'>): Prepaid {
  const paidOnline = roundMoney(totals.paid_online);
  const left = roundMoney(totals.payable - paidOnline);
  if (paidOnline <= 0) return { state: 'none', paidOnline: 0, toCollect: totals.payable, toRefund: 0 };
  if (left > 0) return { state: 'part', paidOnline, toCollect: left, toRefund: 0 };
  if (left < 0) return { state: 'over', paidOnline, toCollect: 0, toRefund: -left };
  return { state: 'covered', paidOnline, toCollect: 0, toRefund: 0 };
}

/**
 * The discount fields for a bill paid online, for both the totals and the payment. The saved discount is sent back
 * unchanged, because the server takes it off otherwise. A profile without discounts refuses any value, so there the
 * fields are left out, which keeps the amount already on the bill.
 */
export function savedDiscountFields(
  saved: { type: DiscountType; value: number | null },
  discountsEnabled: boolean
): { additionalDiscount?: number; discountType?: DiscountType } {
  return saved.value && discountsEnabled ? { additionalDiscount: saved.value, discountType: saved.type } : {};
}

const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * The totals for the payment screen. A reply that does not say what was paid online is a failure, never "nothing was
 * paid": the guest could be charged a second time.
 */
export async function readTotals(params: Parameters<typeof getPaymentTotals>[0]): Promise<PaymentTotals> {
  const totals = await getPaymentTotals(params);
  if (!totals || !isAmount(totals.payable) || !isAmount(totals.paid_online)) {
    throw new Error(t('payment.total_load_failed'));
  }
  return totals;
}
