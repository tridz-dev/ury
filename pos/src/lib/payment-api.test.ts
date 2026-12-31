import { beforeEach, expect, it, vi } from 'vitest';
import { call } from '@ury/core';
import { getPaymentModes } from './payment-api';

vi.mock('@ury/core', () => ({ call: { get: vi.fn() } }));
beforeEach(() => sessionStorage.clear());

it('keeps the type of each method, also when it comes from the session (UB-235)', async () => {
  vi.mocked(call.get).mockResolvedValue({
    message: [
      { mode_of_payment: 'Cash AED', opening_amount: 0, type: 'Cash' },
      { mode_of_payment: 'Card', opening_amount: 0, type: 'Bank' },
    ],
  });
  const modes = [{ mode_of_payment: 'Cash AED', type: 'Cash' }, { mode_of_payment: 'Card', type: 'Bank' }];
  expect(await getPaymentModes()).toEqual(modes);
  expect(await getPaymentModes()).toEqual(modes);
  expect(call.get).toHaveBeenCalledTimes(1);
});
