import { beforeEach, describe, expect, it, vi } from 'vitest';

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
vi.mock('../lib/payment-api', () => ({ getPaymentModes: vi.fn(async () => []) }));
const getTableOrderMock = vi.fn();
vi.mock('../lib/order-api', () => ({
  getTableOrder: (...a: unknown[]) => getTableOrderMock(...a),
}));

import { usePOSStore } from './pos-store';

/** Frappe sends the guest count as text. */
describe('guest count of a loaded table', () => {
  beforeEach(() => {
    usePOSStore.setState({ selectedOrderType: 'Dine In', posProfile: { name: 'P' } as never, activeOrders: [], noOfPax: 1 });
  });

  const saved = {
    name: 'INV-1',
    customer: 'C',
    customer_name: 'C',
    items: [{ name: 'r1', item_code: 'A', item_name: 'A', qty: 1, rate: 5, amount: 5 }],
  };

  it.each([
    ['a saved order', saved],
    ['an order without dishes', { ...saved, items: [] }],
  ])('%s: "2" is the number 2, and "0" or nothing is one guest', async (_name, order) => {
    for (const [sent, guests] of [['2', 2], ['0', 1], [0, 1], [null, 1], [4, 4]] as const) {
      getTableOrderMock.mockResolvedValue({ message: { ...order, no_of_pax: sent } });
      await usePOSStore.getState().loadTableOrder('T-1');
      expect(usePOSStore.getState().error).toBeNull();
      expect(usePOSStore.getState().noOfPax).toBe(guests);
    }
  });
});
