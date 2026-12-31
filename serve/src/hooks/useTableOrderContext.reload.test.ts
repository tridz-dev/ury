import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const { getTableOrder } = vi.hoisted(() => ({ getTableOrder: vi.fn() }))
vi.mock('../lib/table-order-context-api', () => ({
  getTableOrderContext: vi.fn().mockResolvedValue({
    table: { name: 'T1', restaurant_room: null },
    order: null,
    assignment: null,
    permissions: { view: true, modify: true },
  }),
}))
vi.mock('../lib/order-api', () => ({ getTableOrder }))
vi.mock('../lib/customer-api', () => ({ getCustomerGroups: vi.fn(), getCustomerTerritories: vi.fn() }))

import { useServeStore } from '../store/serve-store'
import { useTableOrderContext } from './useTableOrderContext'

it('after a reload, tells the dishes a colleague has sent from the own dishes that were not', async () => {
  getTableOrder.mockResolvedValue({ message: null })
  const { result } = renderHook(() => useTableOrderContext('T1'))
  await waitFor(() => expect(result.current.isOrderReady).toBe(true))

  const dish = { id: 'TEA', item: 'TEA', item_name: 'Tea', name: 'Tea', price: 5, quantity: 1, image: null, course: '' }
  await act(() => useServeStore.getState().addToOrder(dish as never))
  getTableOrder.mockResolvedValue({
    message: {
      name: 'INV-1',
      items: [{ name: 'r1', item_code: 'RICE', item_name: 'Rice', rate: 9, qty: 1, reservation_line_key: 'k1' }],
    },
  })
  await act(() => useServeStore.getState().loadTableOrder('T1', { force: true, keepUnsent: 'failure' }))

  expect(result.current.alreadyOrderedLines.map((line) => line.name)).toEqual(['Rice'])
  expect(result.current.newOrChangedLines.map((line) => line.name)).toEqual(['Tea'])
})
