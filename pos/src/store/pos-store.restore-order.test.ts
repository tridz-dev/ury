import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePOSStore } from './pos-store';
import type { POSInvoice } from '../lib/order-api';

const h = vi.hoisted(() => ({ aggregatorMenu: vi.fn(), restaurantMenu: vi.fn() }));

vi.mock('../lib/menu-api', () => ({
  getAggregatorMenu: h.aggregatorMenu,
  getRestaurantMenu: h.restaurantMenu,
}));

const invoice = (over: Partial<POSInvoice>) =>
  ({
    name: 'INV-7',
    modified: '2026-12-31 10:00:00.000000',
    order_type: 'Delivery',
    customer: 'CUST-1',
    customer_name: 'Sara',
    mobile_number: '',
    no_of_pax: 3,
    custom_comments: 'Gate 2',
    items: [{ name: 'row1', item_code: 'TEA', item_name: 'Tea', qty: 2, rate: 5 }],
    ...over,
  }) as POSInvoice;

beforeEach(() => {
  h.aggregatorMenu.mockReset().mockResolvedValue([]);
  h.restaurantMenu.mockReset().mockResolvedValue([]);
  usePOSStore.setState({ posProfile: { name: 'Till 1', branch: 'Main' } as never });
});

describe('restoreOrderForEdit', () => {
  it.each([false, true])(
    'keeps lines, saved prices and aggregator through the menu load (separate menus %s)',
    async (separate) => {
      // The reset before an edit also asks for the till's own menu; that reply must not win.
      h.restaurantMenu.mockResolvedValue([{ item: 'TEA', item_name: 'Tea', rate: 1, course: 'Main' }]);
      // The aggregator menu has moved on since the order was saved.
      h.aggregatorMenu.mockResolvedValue([
        { item: 'BIRYANI', item_name: 'Aggregator Biryani', rate: 70, course: 'Main' },
        { item: 'TEA', item_name: 'Tea', rate: 9, course: 'Main' },
      ]);
      usePOSStore.setState({ posProfile: { name: 'Till 1', branch: 'Main', separate_menus: separate } as never });
      usePOSStore.getState().restoreOrderForEdit(
        invoice({
          order_type: 'Aggregators',
          customer: 'Talabat',
          custom_aggregator_id: 'Talabat',
          items: [
            { name: 'row1', item_code: 'BIRYANI', item_name: 'Aggregator Biryani', qty: 2, rate: 61 },
            { name: 'row2', item_code: 'TEA', item_name: 'Tea', qty: 1, rate: 8 },
          ] as never,
        }),
      );
      // What the menu list does when the register mounts.
      await usePOSStore.getState().fetchMenuItems();

      const state = usePOSStore.getState();
      expect(state.selectedAggregator).toEqual({ customer: 'Talabat' });
      expect(state.menuItems.map((m) => m.price)).toEqual([70, 9]);
      expect(state.activeOrders).toMatchObject([
        { item: 'BIRYANI', quantity: 2, price: 61 },
        { item: 'TEA', quantity: 1, price: 8 },
      ]);
    },
  );

  it('opens the saved order as an edit of that invoice', () => {
    usePOSStore.getState().restoreOrderForEdit(invoice({}));
    expect(usePOSStore.getState()).toMatchObject({
      isUpdatingOrder: true,
      orderId: 'INV-7',
      lastModifiedTime: '2026-12-31 10:00:00.000000',
      originalOrderType: 'Delivery',
      selectedOrderType: 'Delivery',
      selectedCustomer: { id: 'CUST-1', name: 'Sara' },
      noOfPax: 3,
      orderComment: 'Gate 2',
    });
    expect(usePOSStore.getState().activeOrders).toMatchObject([{ item: 'TEA', quantity: 2 }]);
  });

  it('keeps the aggregator, and loads its menu', () => {
    usePOSStore.getState().restoreOrderForEdit(invoice({ order_type: 'Aggregators', customer: 'Talabat' }));
    expect(usePOSStore.getState().selectedAggregator).toEqual({ customer: 'Talabat' });
    expect(h.aggregatorMenu).toHaveBeenCalledWith('Talabat');
  });
});
