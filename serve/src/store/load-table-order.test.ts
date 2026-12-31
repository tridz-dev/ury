import { beforeEach, describe, expect, it, vi } from 'vitest'

const callGet = vi.fn()

vi.mock('@ury/core', () => ({
  call: {
    get: (...args: unknown[]) => callGet(...args),
    post: vi.fn(),
  },
  storage: { setItem: vi.fn(), getItem: vi.fn() },
  siteCurrencyCode: () => null,
}))

vi.mock('../lib/menu-api', () => ({
  getRestaurantMenu: vi.fn(async () => []),
}))

vi.mock('../lib/pos-profile-api', () => ({
  getCombinedPosProfile: vi.fn(),
  getCurrencyInfo: vi.fn(),
}))

vi.mock('../lib/customer-api', () => ({
  getCustomerGroups: vi.fn(async () => []),
  getCustomerTerritories: vi.fn(async () => []),
}))

import { useServeStore } from '../store/serve-store'

describe('loadTableOrder fail-closed', () => {
  beforeEach(() => {
    callGet.mockReset()
    useServeStore.getState().discardDraft()
    useServeStore.setState({
      selectedTable: 'T1',
      draftTable: 'T1',
      activeOrders: [
        {
          id: 'ITEM-1',
          item: 'ITEM-1',
          item_name: 'Soup',
          name: 'Soup',
          price: 5,
          quantity: 2,
          image: null,
          course: '',
          comment: 'hot',
        },
      ],
      selectedCustomer: { id: 'CUST-1', name: 'Ada', phone: '' },
      noOfPax: 3,
      orderComment: 'window',
      isUpdatingOrder: false,
      orderId: null,
      error: null,
    })
  })

  it('keeps local draft and throws when get_order_invoice fails', async () => {
    callGet.mockRejectedValue(new Error('network down'))
    const before = useServeStore.getState().activeOrders

    await expect(useServeStore.getState().loadTableOrder('T1')).rejects.toThrow(/network down/)

    const after = useServeStore.getState()
    expect(after.activeOrders).toEqual(before)
    expect(after.selectedCustomer?.id).toBe('CUST-1')
    expect(after.noOfPax).toBe(3)
    expect(after.orderComment).toBe('window')
    expect(after.error).toMatch(/network down/)
  })

  it('force reload applies empty server state on explicit reconcile', async () => {
    callGet.mockResolvedValue({ message: null })
    await useServeStore.getState().loadTableOrder('T1', { force: true })
    expect(useServeStore.getState().activeOrders).toHaveLength(0)
    expect(useServeStore.getState().selectedCustomer).toBeNull()
  })

  describe('keeps the dishes that were not sent', () => {
    const row = (code: string, qty: number, key: string, comment = '') => ({
      name: `row-${code}`, item_code: code, item_name: code, rate: 5, qty, amount: 5 * qty, comment, description: '', image: null, reservation_line_key: key,
    })
    const order = (...items: unknown[]) => ({
      message: { name: 'INV-1', customer: 'CUST-2', customer_name: 'Bo', mobile_number: '', no_of_pax: 2, custom_comments: '', modified: 'x', items },
    })
    const dish = (code: string, quantity: number, comment?: string) => ({
      id: code, item: code, item_name: code, name: code, price: 5, quantity, image: null, course: '', comment,
    })
    const lines = () => useServeStore.getState().activeOrders.map((line) => [line.id, line.quantity, line.comment || ''])
    const load = (keepUnsent: 'failure' | 'uncertain') =>
      useServeStore.getState().loadTableOrder('T1', { force: true, keepUnsent })

    beforeEach(async () => {
      useServeStore.setState({ activeOrders: [] })
      await useServeStore.getState().addToOrder(dish('SOUP', 2) as never)
    })

    it('adds them to the order a colleague has opened, as new lines or on top of the same dish', async () => {
      const key = useServeStore.getState().activeOrders[0].uniqueId!
      await useServeStore.getState().addToOrder(dish('TEA', 1) as never)
      callGet.mockResolvedValue(order(row('SOUP', 1, key), row('RICE', 1, 'k2')))
      await load('failure')
      expect(lines()).toEqual([['SOUP', 3, ''], ['RICE', 1, ''], ['TEA', 1, '']])
      expect(useServeStore.getState()).toMatchObject({ orderId: 'INV-1', isUpdatingOrder: true })
      expect(useServeStore.getState().selectedCustomer?.id).toBe('CUST-2')
      expect(useServeStore.getState().hasUnsentDraft()).toBe(true)
      expect(useServeStore.getState().sentItems.map((line) => [line.id, line.quantity])).toEqual([['SOUP', 1], ['RICE', 1]])
    })

    it('does not lose the note of a dish the colleague ordered without it', async () => {
      const key = useServeStore.getState().activeOrders[0].uniqueId!
      useServeStore.getState().updateItemComment(key, 'no salt')
      callGet.mockResolvedValue(order(row('SOUP', 1, key)))
      await load('failure')
      expect(lines()).toEqual([['SOUP', 1, ''], ['SOUP', 2, 'no salt']])
      expect(new Set(useServeStore.getState().activeOrders.map((line) => line.reservationLineKey)).size).toBe(2)
    })

    it('keeps only what was added to a sent dish', async () => {
      callGet.mockResolvedValue(order(row('RICE', 1, 'k2')))
      await useServeStore.getState().loadTableOrder('T1', { force: true })
      await useServeStore.getState().updateQuantity('k2', 3)
      callGet.mockResolvedValue(order(row('RICE', 2, 'k2')))
      await load('failure')
      expect(lines()).toEqual([['RICE', 4, '']])
    })

    it('keeps the cart when nothing was saved', async () => {
      callGet.mockResolvedValue({ message: null })
      await load('uncertain')
      expect(lines()).toEqual([['SOUP', 2, '']])
      expect(useServeStore.getState()).toMatchObject({ noOfPax: 3, orderComment: 'window', orderId: null })
      expect(useServeStore.getState().selectedCustomer?.id).toBe('CUST-1')
    })

    it('does not add them a second time when an unclear send was saved after all', async () => {
      const key = useServeStore.getState().activeOrders[0].uniqueId!
      callGet.mockResolvedValue(order(row('SOUP', 2, key)))
      await load('uncertain')
      expect(lines()).toEqual([['SOUP', 2, '']])
      expect(useServeStore.getState().hasUnsentDraft()).toBe(false)
    })
  })

  it('coerces string no_of_pax from the API so + increments numerically', async () => {
    callGet.mockResolvedValue({
      message: {
        name: 'INV-1',
        customer: 'CUST-1',
        customer_name: 'Ada',
        mobile_number: '',
        no_of_pax: '1',
        custom_comments: '',
        modified: '2026-01-01 00:00:00',
        items: [
          {
            name: 'row-1',
            item_code: 'ITEM-1',
            item_name: 'Soup',
            rate: 5,
            qty: 1,
            amount: 5,
            comment: '',
            description: '',
            image: null,
          },
        ],
      },
    })
    await useServeStore.getState().loadTableOrder('T1', { force: true })
    expect(useServeStore.getState().noOfPax).toBe(1)

    useServeStore.getState().setNoOfPax(useServeStore.getState().noOfPax + 1)
    expect(useServeStore.getState().noOfPax).toBe(2)
  })
})
