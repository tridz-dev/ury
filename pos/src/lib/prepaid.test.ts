import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call } from '@ury/core';
import { prepaidOf, readTotals } from './prepaid';

vi.mock('@ury/core', () => ({ call: { get: vi.fn() } }));

describe('prepaidOf', () => {
  it.each([
    [184, 0, { state: 'none', paidOnline: 0, toCollect: 184, toRefund: 0 }],
    [184, 184, { state: 'covered', paidOnline: 184, toCollect: 0, toRefund: 0 }],
    [204, 184, { state: 'part', paidOnline: 184, toCollect: 20, toRefund: 0 }],
    [160, 184, { state: 'over', paidOnline: 184, toCollect: 0, toRefund: 24 }],
    [0.3, 0.1 + 0.2, { state: 'covered', paidOnline: 0.3, toCollect: 0, toRefund: 0 }],
    [0.3, 0.1, { state: 'part', paidOnline: 0.1, toCollect: 0.2, toRefund: 0 }],
  ])('bill %s, paid online %s', (payable, paid_online, expected) => {
    expect(prepaidOf({ payable, paid_online })).toEqual(expected);
  });
});

describe('readTotals', () => {
  const params = { invoice: 'INV', pos_profile: 'P', table: null, additionalDiscount: null };
  beforeEach(() => vi.mocked(call.get).mockReset());

  it('returns the reply when it says what was paid online', async () => {
    const message = { subtotal: 10, discount: 0, payable: 10, paid_online: 0 };
    vi.mocked(call.get).mockResolvedValue({ message });
    await expect(readTotals(params)).resolves.toEqual(message);
  });

  it.each([undefined, null, '184', NaN, -1])('fails when paid_online is %s', async (paid_online) => {
    vi.mocked(call.get).mockResolvedValue({ message: { subtotal: 10, discount: 0, payable: 10, paid_online } });
    await expect(readTotals(params)).rejects.toThrow('Could not load the total.');
  });

  it('fails on an empty reply', async () => {
    vi.mocked(call.get).mockResolvedValue({});
    await expect(readTotals(params)).rejects.toThrow();
  });
});
