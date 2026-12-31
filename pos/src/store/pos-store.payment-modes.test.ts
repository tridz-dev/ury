import { expect, it, vi } from 'vitest';

vi.mock('@ury/core', () => ({
  call: { get: vi.fn(), post: vi.fn() },
  storage: { setItem: vi.fn(), getItem: vi.fn() },
  siteCurrencyCode: () => null,
  currencyDisplaySymbol: () => '',
}));
vi.mock('../lib/menu-api', () => ({
  getRestaurantMenu: vi.fn(async () => []),
  getAggregatorMenu: vi.fn(async () => []),
}));
vi.mock('../lib/pos-profile-api', () => ({
  getCombinedPosProfile: vi.fn(),
  getCurrencyInfo: vi.fn(),
}));
vi.mock('../lib/menu-course-api', () => ({ getMenuCourses: vi.fn(async () => []) }));
vi.mock('../lib/customer-api', () => ({
  getCustomerGroups: vi.fn(async () => []),
  getCustomerTerritories: vi.fn(async () => []),
}));
vi.mock('../lib/payment-api', () => ({ getPaymentModes: vi.fn(async () => [
    { mode_of_payment: 'Card', type: 'Bank' },
    { mode_of_payment: 'Cash AED', type: 'Cash' },
    { mode_of_payment: 'Cash', type: 'General' },
  ])  }));
vi.mock('../lib/order-api', () => ({}));

import { usePOSStore } from './pos-store';

it('cash is the methods of type Cash, whatever they are called (UB-235)', async () => {
  await usePOSStore.getState().fetchPaymentModes();
  expect(usePOSStore.getState()).toMatchObject({ paymentModes: ['Card', 'Cash AED', 'Cash'], cashModes: ['Cash AED'] });
});
