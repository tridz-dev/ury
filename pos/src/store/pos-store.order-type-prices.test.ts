import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ury/core', () => ({
  call: { get: vi.fn(), post: vi.fn() },
  storage: { setItem: vi.fn(), getItem: vi.fn() },
  siteCurrencyCode: () => null,
  currencyDisplaySymbol: () => '',
}));
const PRICES: Record<string, number> = { 'Dine In': 120, 'Take Away': 125, Delivery: 130 };
vi.mock('../lib/menu-api', () => ({
  getRestaurantMenu: vi.fn(async (_profile: string, _room: string | null, type: string) => [
    { item: 'DISH', item_name: 'Dish', rate: PRICES[type] },
  ]),
  getAggregatorMenu: vi.fn(async () => [{ item: 'DISH', item_name: 'Dish', rate: 150 }]),
}));
vi.mock('../lib/pos-profile-api', () => ({ getCombinedPosProfile: vi.fn(), getCurrencyInfo: vi.fn() }));
vi.mock('../lib/menu-course-api', () => ({ getMenuCourses: vi.fn(async () => []) }));
vi.mock('../lib/customer-api', () => ({
  getCustomerGroups: vi.fn(async () => []),
  getCustomerTerritories: vi.fn(async () => []),
}));
vi.mock('../lib/payment-api', () => ({ getPaymentModes: vi.fn(async () => []) }));
vi.mock('../lib/order-api', () => ({ getTableOrder: vi.fn() }));

import { getRestaurantMenu } from '../lib/menu-api';
import { getTableOrder } from '../lib/order-api';
import { usePOSStore } from './pos-store';

const store = () => usePOSStore.getState();
const prices = () => store().activeOrders.map((line) => line.price);
const flush = () => new Promise((resolve) => setTimeout(resolve));
const row = (item_code: string, rate: number, price_list_rate = rate) =>
  ({ name: item_code, item_code, item_name: item_code, qty: 1, rate, price_list_rate });

async function openTableOrder(separate_menus: number, items = [row('DISH', 120)]) {
  usePOSStore.setState({ posProfile: { name: 'P', branch: 'B', separate_menus } as never });
  vi.mocked(getTableOrder).mockResolvedValue({
    message: { name: 'INV-1', order_type: 'Dine In', items },
  } as never);
  store().setSelectedOrderType('Dine In');
  store().setSelectedTable('T1', 'Hall');
  await flush();
}

describe('pos-store order type change prices', () => {
  beforeEach(() => usePOSStore.setState({ selectedTable: null, selectedRoom: null, originalOrderType: null }));

  it('shows the prices of the new order type, and the saved ones when moved back', async () => {
    await openTableOrder(1);
    store().changeOrderTypeOnUpdate('Delivery');
    await flush();
    expect(prices()).toEqual([130]);
    expect(getRestaurantMenu).toHaveBeenLastCalledWith('P', null, 'Delivery');
    store().changeOrderTypeOnUpdate('Dine In');
    await flush();
    expect(prices()).toEqual([120]);
  });

  it('shows the aggregator prices', async () => {
    await openTableOrder(1);
    store().changeOrderTypeOnUpdate('Aggregators');
    await store().fetchAggregatorMenu('App');
    expect(prices()).toEqual([150]);
  });

  it('keeps a price set by hand and an item the new menu does not have', async () => {
    await openTableOrder(1, [row('DISH', 100, 120), row('SOUP', 40)]);
    store().changeOrderTypeOnUpdate('Delivery');
    await flush();
    expect(prices()).toEqual([100, 40]);
  });

  it('leaves the cart alone when the branch has one menu', async () => {
    await openTableOrder(0, [row('DISH', 119)]);
    store().changeOrderTypeOnUpdate('Delivery');
    await flush();
    expect(prices()).toEqual([119]);
  });

  it('drops the answer of an older menu request', async () => {
    await openTableOrder(1);
    let answerLate: (items: never[]) => void = () => {};
    vi.mocked(getRestaurantMenu).mockImplementationOnce(() => new Promise((resolve) => { answerLate = resolve; }));
    store().changeOrderTypeOnUpdate('Take Away');
    store().changeOrderTypeOnUpdate('Delivery');
    await flush();
    answerLate([{ item: 'DISH', item_name: 'Dish', rate: 125 }] as never[]);
    await flush();
    expect(prices()).toEqual([130]);
    expect(store().menuItems[0].price).toBe(130);
  });
});
