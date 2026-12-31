import { call } from '@ury/core';

export interface PaymentMode {
  mode_of_payment: string;
  /** The type of the Mode of Payment. The name says nothing: cash can be called "Cash AED" or have an Arabic name. */
  type?: string | null;
}

interface PaymentModeResponse {
  message: PaymentMode[];
}

export const getPaymentModes = async (): Promise<PaymentMode[]> => {
  // Check session storage first
  const cached = sessionStorage.getItem('payment_methods');
  if (cached) {
    return JSON.parse(cached);
  }

  try {
    const response = await call.get<PaymentModeResponse>("ury.ury_pos.api.getModeOfPayment");

    const paymentModes = response.message.map(({ mode_of_payment, type }) => ({ mode_of_payment, type }));
    
    // Cache in session storage
    sessionStorage.setItem('payment_methods', JSON.stringify(paymentModes));
    
    return paymentModes;
  } catch (error) {
    console.error('Failed to fetch payment modes:', error);
    throw error;
  }
}; 

export type DiscountType = 'percentage' | 'amount';

export interface PaymentTotals {
  /** Bill total before the discount */
  subtotal: number;
  discount: number;
  /** The bill total after rounding, before loyalty points (servers before the loyalty layer leave it out). */
  bill_total?: number;
  /** Paid with loyalty points: a payment line, not a discount. */
  loyalty?: number;
  loyalty_points?: number;
  /** The bill total less the points, rounded by the server. The online payment is not taken off: see lib/prepaid.ts. */
  payable: number;
  /** Money already received online for this bill and still held (0 when none). */
  paid_online: number;
}

/** The totals the server will save for this bill and discount. */
export async function getPaymentTotals(params: {
  invoice: string;
  pos_profile: string;
  table: string | null;
  /** Left out together with the type to keep the discount amount already on the bill. */
  additionalDiscount?: number | null;
  /** Left out when a payment panel's discount is already on the draft and must be kept. */
  discountType?: DiscountType;
}): Promise<PaymentTotals> {
  const res = await call.get('ury.ury.doctype.ury_order.ury_order.get_payment_totals', params);
  return res.message;
}

/** The payment page opens on a draft. Returns what to tell the cashier about changes made to it just now. */
export async function checkBillBeforePayment(invoice: string): Promise<string[]> {
  const res = await call.post('ury.ury.doctype.ury_order.ury_order.before_payment', { invoice });
  return Array.isArray(res?.message) ? res.message : [];
}
