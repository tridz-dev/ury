import { describe, expect, it } from 'vitest';
import { getCombinedOrderTotals, payableTotal } from './invoice-api';

describe('payableTotal', () => {
  it('uses the rounded total, or the grand total when rounding is off', () => {
    expect(payableTotal({ rounded_total: 199, grand_total: 198.6 })).toBe(199);
    expect(payableTotal({ rounded_total: 0, grand_total: 198 })).toBe(198);
    expect(getCombinedOrderTotals({ rounded_total: 0, grand_total: 198, custom_merged_total: 0 } as any)).toEqual({ grandTotal: 198, roundedTotal: 198 });
  });
});
