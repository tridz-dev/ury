import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { createOrdersSlice, type OrdersSlice, type POSInvoice } from './orders-slice';
import { getPaidOnline, getPOSInvoices } from '../../lib/invoice-api';

vi.mock('@ury/core', () => ({ call: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../lib/invoice-api', () => ({
  getPOSInvoices: vi.fn(),
  getPOSInvoiceItems: vi.fn().mockResolvedValue({ items: [], taxes: [] }),
  getSplitGroup: vi.fn().mockResolvedValue({ invoices: [] }),
  mapSplitGroupInvoiceToPOSInvoice: vi.fn(),
  searchPosInvoice: vi.fn(),
  getPaidOnline: vi.fn(),
}));

const row = { name: 'INV-1', status: 'Draft', restaurant_table: null } as POSInvoice;

describe('selectOrder and money already paid online', () => {
  const store = create<OrdersSlice>()(createOrdersSlice);
  beforeEach(() => {
    vi.mocked(getPaidOnline).mockReset();
  });

  it('asks the server when the row does not say', async () => {
    vi.mocked(getPaidOnline).mockResolvedValue(184);
    await store.getState().selectOrder(row);
    expect(store.getState().selectedOrder?.paid_online).toBe(184);
  });

  it('takes what the row says', async () => {
    await store.getState().selectOrder({ ...row, paid_online: 0 });
    expect(getPaidOnline).not.toHaveBeenCalled();
    expect(store.getState().selectedOrder?.paid_online).toBe(0);
  });

  it('shows an error, not an unpaid bill, when the server cannot say', async () => {
    vi.mocked(getPaidOnline).mockRejectedValue(new Error('Could not load the total.'));
    await store.getState().selectOrder(row);
    expect(store.getState().selectedOrderError).toBe('Could not load the total.');
  });
});

describe('a list that cannot be loaded', () => {
  it('leaves the sign-in error alone, which would replace the whole app', async () => {
    vi.mocked(getPOSInvoices).mockRejectedValue(new Error('Network down'));
    const store = create<OrdersSlice & { error?: string }>()(createOrdersSlice);
    await store.getState().fetchOrders();
    expect(store.getState().ordersError).toBe('Network down');
    expect(store.getState().error).toBeUndefined();
  });
});
