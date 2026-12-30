import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePOSStore } from './pos-store';
import type { POSInvoice } from '../lib/order-api';

const h = vi.hoisted(() => ({ aggregatorMenu: vi.fn(), restaurantMenu: vi.fn() }));

vi.mock('../lib/menu-api', () => ({
  getAggregatorMenu: h.aggregatorMenu,
  getRestaurantMenu: h.restaurantMenu,
}));

const row = (item: string, rate: number) => ({ item, item_name: item, item_image: null, rate, course: 'Main' });
const menu = () => usePOSStore.getState().menuItems.map((entry) => [entry.item, entry.price]);
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** A reply the test sends when it chooses. */
const held = () => {
  let answer: (value: unknown) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  const reply = new Promise((resolve, reject) => {
    answer = resolve;
    fail = reject;
  });
  return { reply, answer, fail };
};

beforeEach(() => {
  h.aggregatorMenu.mockReset().mockResolvedValue([row('AGG', 9)]);
  h.restaurantMenu.mockReset().mockResolvedValue([row('OWN', 5)]);
  usePOSStore.setState({
    posProfile: { name: 'Till 1', branch: 'Main' } as never,
    selectedOrderType: 'Take Away',
    selectedAggregator: null,
    menuItems: [],
    menuLoading: false,
    error: null,
    isUpdatingOrder: false,
    orderId: null,
    activeOrders: [],
  });
});

describe('the menu while an aggregator is selected', () => {
  it('is the aggregator menu when the menu list loads again, as it does when the register opens', async () => {
    usePOSStore.setState({ selectedOrderType: 'Aggregators', selectedAggregator: { customer: 'Talabat' } });
    await usePOSStore.getState().fetchMenuItems();
    expect(h.aggregatorMenu).toHaveBeenCalledWith('Talabat');
    expect(h.restaurantMenu).not.toHaveBeenCalled();
    expect(menu()).toEqual([['AGG', 9]]);
  });

  it('stays the aggregator menu after an edit is opened', async () => {
    usePOSStore.getState().restoreOrderForEdit({
      name: 'INV-7',
      order_type: 'Aggregators',
      customer: 'Talabat',
      items: [],
    } as unknown as POSInvoice);
    await usePOSStore.getState().fetchMenuItems();
    await settle();
    expect(menu()).toEqual([['AGG', 9]]);
  });

  it('comes back when the order type returns to Aggregators', async () => {
    usePOSStore.setState({ selectedAggregator: { customer: 'Talabat' } });
    usePOSStore.getState().setSelectedOrderType('Aggregators');
    await settle();
    expect(menu()).toEqual([['AGG', 9]]);
  });

  it('comes back when an edited order returns to Aggregators', async () => {
    usePOSStore.setState({
      isUpdatingOrder: true,
      orderId: 'INV-7',
      originalOrderType: 'Aggregators',
      selectedAggregator: { customer: 'Talabat' },
    });
    usePOSStore.getState().changeOrderTypeOnUpdate('Aggregators');
    await settle();
    expect(menu()).toEqual([['AGG', 9]]);
  });

  it.each(['answer', 'fail'] as const)('ignores a late %s from the earlier menu', async (outcome) => {
    const own = held();
    const aggregator = held();
    h.restaurantMenu.mockReturnValue(own.reply);
    h.aggregatorMenu.mockReturnValue(aggregator.reply);
    const first = usePOSStore.getState().fetchMenuItems();
    usePOSStore.setState({ selectedOrderType: 'Aggregators', selectedAggregator: { customer: 'Talabat' } });
    const second = usePOSStore.getState().fetchAggregatorMenu('Talabat');

    if (outcome === 'answer') own.answer([row('OWN', 5)]);
    else own.fail(new Error('offline'));
    await first;
    // Still loading the aggregator's menu, and no error from a request nobody waits for.
    expect(usePOSStore.getState()).toMatchObject({ menuLoading: true, error: null });

    aggregator.answer([row('AGG', 9)]);
    await second;
    expect(menu()).toEqual([['AGG', 9]]);
    expect(usePOSStore.getState().menuLoading).toBe(false);
  });
});
