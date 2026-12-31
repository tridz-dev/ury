import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ answers: {} as Record<string, (value: unknown) => void>, stock: (_: unknown) => undefined as void }));
vi.mock('../lib/order-api', () => ({
  getTableOrder: (table: string) => new Promise((resolve) => (h.answers[table] = resolve)),
}));
vi.mock('../lib/menu-api', () => ({ getRestaurantMenu: vi.fn(async () => []), getAggregatorMenu: vi.fn(async () => []) }));
vi.mock('../lib/availability-api', () => ({
  getItemAvailability: () => new Promise((resolve) => (h.stock = resolve)),
  invalidateAvailabilityCache: vi.fn(),
}));

import { putBack } from '../lib/send-order';
import type { PendingSend } from '../lib/pending-send';
import { usePOSStore } from './pos-store';

const store = () => usePOSStore.getState();
const flush = () => new Promise((resolve) => setTimeout(resolve));
const answer = async (table: string) => {
  h.answers[table]({
    message: {
      name: `INV-${table}`,
      restaurant_table: table,
      order_type: 'Dine In',
      items: [{ name: 'r', item_code: `DISH-${table}`, item_name: 'Dish', qty: 1, rate: 5 }],
    },
  });
  await flush();
};
const shown = () => [store().selectedTable, store().orderId, store().activeOrders.map((line) => line.id).join()];

beforeEach(() => {
  h.answers = {};
  usePOSStore.setState({ posProfile: null, pendingSend: null, activeOrders: [], orderId: null, isUpdatingOrder: false, orderLoading: false });
});

it.each([[['T2', 'T5']], [['T5', 'T2']]])('two tables tapped, answers in the order %s: bill and table belong together', async (order) => {
  store().setSelectedTable('T2', 'Hall');
  store().setSelectedTable('T5', 'Hall');
  await answer(order[0]);
  // Still loading until the table on screen has answered.
  expect(store().orderLoading).toBe(order[0] !== 'T5');
  await answer(order[1]);
  expect(shown()).toEqual(['T5', 'INV-T5', 'DISH-T5']);
  expect(store().orderLoading).toBe(false);
});

const other = { name: 'INV-9', order_type: 'Delivery', restaurant_table: null, customer: 'C', items: [] };
it.each([
  ['a new takeaway', () => store().setSelectedOrderType('Take Away')],
  ['another order opened for editing', () => store().restoreOrderForEdit(other as never)],
  ['dishes put back', () => putBack({ cart: { activeOrders: [{ id: 'SENT', quantity: 1 }], selectedTable: null, orderId: null } } as unknown as PendingSend)],
  ['an emptied register', () => store().resetOrderState()],
  ['the captain leaving the table', () => store().clearTableOrder()],
])('a table that loads late does not change %s, and leaves nothing loading', async (_, action) => {
  store().setSelectedTable('T2', 'Hall');
  action();
  const before = shown();
  await answer('T2');
  expect(shown()).toEqual(before);
  expect(store().orderLoading).toBe(false);
});

it('takes no dish while the order of the table is loading', async () => {
  store().setSelectedTable('T2', 'Hall');
  expect(await store().addToOrder({ id: 'X', item: 'X', quantity: 1 } as never)).toBe(false);
});
