import { call } from '@ury/core';
import { getPOSInvoiceItems, type POSInvoiceItem, type POSInvoiceTax } from '../../lib/invoice-api';
import { formatMergedTableLabel } from '../../lib/table-utils';
import { roundMoney } from '../../lib/prepaid';
import type { DiscountType } from '../../lib/payment-api';

/** The saved bill, always read from the server: the order list can be out of date (for example after adding dishes). */
export interface Bill {
  name: string;
  docstatus: number;
  customer: string;
  customer_name?: string | null;
  order_type?: string | null;
  restaurant_table?: string | null;
  custom_merged_tables?: string | null;
  custom_merged_pos_invoice?: string | null;
  invoice_printed: number | string;
  additional_discount_percentage?: number | null;
  discount_amount?: number | null;
}

export interface BillLines {
  items: POSInvoiceItem[];
  taxes: POSInvoiceTax[];
}

export async function fetchBill(invoice: string): Promise<Bill> {
  const res = await call.get('frappe.client.get', { doctype: 'POS Invoice', name: invoice });
  if (!res?.message?.name) throw new Error('Empty reply');
  return res.message;
}

/** The dishes of the bill, with those of the bill merged into it: they are paid together. */
export async function fetchBillLines(bill: Bill): Promise<BillLines> {
  const names = [bill.name, bill.custom_merged_pos_invoice].filter((name): name is string => !!name);
  const parts = await Promise.all(names.map(getPOSInvoiceItems));
  return { items: parts.flatMap((part) => part.items), taxes: parts.flatMap((part) => part.taxes) };
}

export const billTableLabel = (bill: Bill) =>
  bill.restaurant_table ? formatMergedTableLabel(bill.restaurant_table, bill.custom_merged_tables) : null;

export interface Discount {
  type: DiscountType;
  /** null: no discount. */
  value: number | null;
}

/** The discount saved on the bill: a percentage wins, otherwise a fixed amount. */
export function savedDiscount(bill: Bill): Discount {
  const percentage = Number(bill.additional_discount_percentage) || 0;
  const amount = Number(bill.discount_amount) || 0;
  if (percentage) return { type: 'percentage', value: percentage };
  return amount > 0 ? { type: 'amount', value: amount } : { type: 'percentage', value: null };
}

/** The next three round amounts a guest is likely to hand over: 105 gives 110, 150, 200. */
export function nextNotes(due: number): number[] {
  const notes: number[] = [];
  if (due <= 0) return notes;
  for (let scale = 1; notes.length < 3; scale *= 10) {
    for (const note of [5 * scale, 10 * scale]) {
      const next = roundMoney((Math.floor(due / note) + 1) * note);
      if (note >= due / 50 && notes.length < 3 && !notes.includes(next)) notes.push(next);
    }
  }
  return notes;
}
