import { call } from '@ury/core';
import type { POSInvoiceItem } from '../../lib/invoice-api';
import { formatMergedTableLabel } from '../../lib/table-utils';
import { roundMoney } from '../../lib/prepaid';
import type { DiscountType } from '../../lib/payment-api';

/** The saved bill, always read from the server: the order list can be out of date (for example after adding dishes). */
export interface Bill {
  name: string;
  docstatus: number;
  customer: string;
  customer_name?: string | null;
  mobile_number?: string | null;
  order_type?: string | null;
  restaurant_table?: string | null;
  custom_merged_tables?: string | null;
  custom_merged_pos_invoice?: string | null;
  invoice_printed: number | string;
  cashier?: string | null;
  additional_discount_percentage?: number | null;
  discount_amount?: number | null;
  /** The dishes added up, before discount and before any tax that is added on top. */
  total: number;
  items: POSInvoiceItem[];
  payments?: Array<{ mode_of_payment: string; amount: number; reference_no?: string | null }>;
  taxes?: Array<{
    description: string;
    included_in_print_rate?: number;
    tax_amount: number;
    tax_amount_after_discount_amount: number;
  }>;
}

export interface BillTax {
  description: string;
  amount: number;
}

export interface BillLines {
  items: POSInvoiceItem[];
  subtotal: number;
  /** On top of the prices, before a discount on the whole bill, so subtotal plus these less the discount is the total. */
  addedTaxes: BillTax[];
  /** Already in the prices: the part of the total that is tax. */
  includedTaxes: BillTax[];
}

export async function fetchBill(invoice: string): Promise<Bill> {
  const res = await call.get('frappe.client.get', { doctype: 'POS Invoice', name: invoice });
  if (!res?.message?.name) throw new Error('Empty reply');
  return res.message;
}

/** The dishes of the bill, with those of the bill merged into it: they are paid together. */
export async function fetchBillLines(bill: Bill): Promise<BillLines> {
  const names = [bill.name, bill.custom_merged_pos_invoice].filter((name): name is string => !!name);
  const bills = await Promise.all(names.map(fetchBill));
  const taxes = bills.flatMap((part) => part.taxes ?? []);
  return {
    items: bills.flatMap((part) => part.items),
    subtotal: roundMoney(bills.reduce((sum, part) => sum + part.total, 0)),
    addedTaxes: byDescription(
      taxes.filter((tax) => !tax.included_in_print_rate).map((tax) => ({ description: tax.description, amount: tax.tax_amount }))
    ),
    includedTaxes: byDescription(
      taxes
        .filter((tax) => tax.included_in_print_rate)
        .map((tax) => ({ description: tax.description, amount: tax.tax_amount_after_discount_amount }))
    ),
  };
}

/** One line per tax: two merged bills carry the same one. */
function byDescription(taxes: BillTax[]): BillTax[] {
  const sums = new Map<string, number>();
  for (const { description, amount } of taxes) sums.set(description, roundMoney((sums.get(description) ?? 0) + amount));
  return [...sums].map(([description, amount]) => ({ description, amount })).filter((tax) => tax.amount !== 0);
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

/** An amount for a field the cashier can type in: whole, or with at least two decimals. */
export function amountText(value: number): string {
  if (value <= 0) return '';
  return Number.isInteger(value) ? String(value) : value.toFixed(Math.max(2, String(value).split('.')[1]?.length ?? 0));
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
