import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { usePOSStore } from '../../store/pos-store';
import { useTableOrderContext } from './useTableOrderContext';

const h = vi.hoisted(() => ({ answer: (_: unknown) => undefined as void }));
vi.mock('../../lib/table-order-context-api', () => ({
  getTableOrderContext: () => new Promise((resolve) => (h.answer = resolve)),
}));

beforeEach(() => usePOSStore.setState({ selectedTable: 'T1', orderId: 'INV-2', isUpdatingOrder: true, fetchMenuItems: vi.fn(), loadTableOrder: vi.fn() }));

// A refused order is put back once the store names its table, so not before the page loads that table.
it('names the table only when its order is being loaded, also when it was open before', async () => {
  renderHook(() => useTableOrderContext('T1'));
  expect(usePOSStore.getState()).toMatchObject({ selectedTable: null, orderId: null, isUpdatingOrder: false });
  await act(async () => h.answer({ permissions: { view: true }, table: { restaurant_room: 'R1' } }));
  expect(usePOSStore.getState().selectedTable).toBe('T1');
  expect(usePOSStore.getState().loadTableOrder).toHaveBeenCalledWith('T1');
});
