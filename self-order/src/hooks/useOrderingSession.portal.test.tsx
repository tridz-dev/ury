import { sessionStorageKey } from '../lib/cartStorage'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  openWebSession: vi.fn(),
  getStoredWebContext: vi.fn(),
  getStoredContext: vi.fn(),
  getMenu: vi.fn(),
  getCurrentOrder: vi.fn(),
  getStatus: vi.fn(),
  addItems: vi.fn(),
  requestBill: vi.fn(),
  createPaymentRequest: vi.fn(),
  clearStoredContext: vi.fn(),
}))
vi.mock('../lib/api', () => api)
vi.mock('../lib/availability', () => ({
  getItemAvailability: vi.fn().mockResolvedValue({ sellable: true }),
  getAvailabilityMessage: vi.fn(),
}))
const navMock = vi.hoisted(() => ({ load: vi.fn(), replaceSearch: vi.fn() }))
vi.mock('../lib/nav', () => ({ nav: navMock }))

import { useOrderingSession } from './useOrderingSession'
import { getItemAvailability } from '../lib/availability'
import type { MenuItem, OrderingContext } from '../lib/api'

const item = (code: string, rate = 10): MenuItem => ({
  item: code, item_name: code, rate, special_dish: 0, disabled: 0, item_image: null, course: null, course_label: null,
})

const webContext = (session = 'WEB-1', order_type = 'Take Away'): OrderingContext => ({
  session, source: 'Web', branch: 'Main', company: 'Co', table: null, order_type, layout: 'Mobile',
  capabilities: {
    product_detail_enabled: false, show_item_images: false, show_item_descriptions: false,
    item_notes_enabled: true, request_bill_enabled: false, customer_payment_enabled: false,
    payment_link_enabled: false, pay_at_counter_enabled: true, add_to_running_table_enabled: false,
  },
  session_idle_timeout_minutes: 30,
})

function setSearch(search: string) {
  vi.stubGlobal('location', { ...window.location, search, pathname: '/ury/order' })
}

const cartKey = (session: string) => 'ury_order_cart:' + sessionStorageKey(session)

describe('useOrderingSession portal mode', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    Object.values(api).forEach((f) => f.mockReset())
    navMock.load.mockReset()
    navMock.replaceSearch.mockReset()
    api.getStoredWebContext.mockReturnValue(null)
    api.getStoredContext.mockReturnValue(null)
    api.getMenu.mockResolvedValue({ items: [item('TEA'), item('CAKE', 25)], modified_time: null, name: null })
    api.getCurrentOrder.mockResolvedValue({ invoice: null, items: [], grand_total: 0, billed: false })
    localStorage.clear()
    sessionStorage.clear()
  })

  it('opens a Take Away web session from ?mode=takeaway&branch=', async () => {
    setSearch('?mode=takeaway&branch=Main')
    api.openWebSession.mockResolvedValue(webContext())
    const { result } = renderHook(() => useOrderingSession())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(api.openWebSession).toHaveBeenCalledWith('Main', 'Take Away')
    expect(api.bootstrap).not.toHaveBeenCalled()
    expect(result.current.isPortal).toBe(true)
  })

  it('opens Delivery for ?mode=delivery', async () => {
    setSearch('?mode=delivery&profile=P1')
    api.openWebSession.mockResolvedValue(webContext('WEB-2', 'Delivery'))
    const { result } = renderHook(() => useOrderingSession())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(api.openWebSession).toHaveBeenCalledWith('P1', 'Delivery')
  })

  it('reuses a stored web session instead of opening another', async () => {
    setSearch('?mode=takeaway&branch=Main')
    api.getStoredWebContext.mockReturnValue(webContext('WEB-OLD'))
    const { result } = renderHook(() => useOrderingSession())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(api.openWebSession).not.toHaveBeenCalled()
    expect(result.current.context?.session).toBe('WEB-OLD')
  })

  it('shows the mode selector for a branch link without a mode, then opens the chosen mode', async () => {
    setSearch('?branch=Main')
    const { result } = renderHook(() => useOrderingSession())
    await waitFor(() => expect(result.current.needsMode).toBe(true))
    expect(api.openWebSession).not.toHaveBeenCalled()

    api.openWebSession.mockResolvedValue(webContext('WEB-3', 'Delivery'))
    await act(async () => result.current.chooseMode('delivery'))
    await waitFor(() => expect(result.current.context?.session).toBe('WEB-3'))
    expect(api.openWebSession).toHaveBeenCalledWith('Main', 'Delivery')
    expect(navMock.replaceSearch).toHaveBeenCalledWith('?mode=delivery&branch=Main')
    expect(result.current.needsMode).toBe(false)
  })

  it('a QR token still goes through bootstrap and is not portal mode', async () => {
    setSearch('?t=abc&mode=delivery&branch=Main')
    api.bootstrap.mockResolvedValue({ ...webContext('QR-1'), source: 'QR Table', table: 'T1', order_type: 'Dine In' })
    const { result } = renderHook(() => useOrderingSession())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(api.bootstrap).toHaveBeenCalledWith('abc')
    expect(api.openWebSession).not.toHaveBeenCalled()
    expect(result.current.isPortal).toBe(false)
  })

  it('persists the cart per session and restores it after a reload', async () => {
    setSearch('?mode=takeaway&branch=Main')
    api.openWebSession.mockResolvedValue(webContext())
    const first = renderHook(() => useOrderingSession())
    await waitFor(() => expect(first.result.current.loading).toBe(false))
    act(() => first.result.current.addToCart(item('TEA'), { comment: 'no sugar' }))
    act(() => first.result.current.addToCart(item('TEA')))
    act(() => first.result.current.addToCart(item('CAKE', 25)))
    expect(JSON.parse(localStorage.getItem(cartKey('WEB-1'))!)).toHaveLength(2)
    first.unmount()

    api.getStoredWebContext.mockReturnValue(webContext())
    const second = renderHook(() => useOrderingSession())
    await waitFor(() => expect(second.result.current.loading).toBe(false))
    expect(second.result.current.cartCount).toBe(3)
    expect(second.result.current.cart.TEA.comment).toBe('no sugar')
  })

  it('drops cart lines that left the menu and takes rates from the menu', async () => {
    setSearch('?mode=takeaway&branch=Main')
    localStorage.setItem(
      cartKey('WEB-1'),
      JSON.stringify([{ item: 'TEA', qty: 2 }, { item: 'GONE', qty: 1 }]),
    )
    api.getStoredWebContext.mockReturnValue(webContext())
    const { result } = renderHook(() => useOrderingSession())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(Object.keys(result.current.cart)).toEqual(['TEA'])
    expect(result.current.cartTotal).toBe(20)
  })

  it('resetSession does not run on its own and a QR session keeps no localStorage cart', async () => {
    setSearch('?t=abc')
    api.bootstrap.mockResolvedValue({ ...webContext('QR-1'), source: 'QR Table', table: 'T1' })
    const { result } = renderHook(() => useOrderingSession())
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => result.current.addToCart(item('TEA')))
    expect(localStorage.getItem(cartKey('QR-1'))).toBeNull()
  })

  describe('checkout', () => {
    const order = { invoice: 'POS-1', items: [], grand_total: 25, billed: false }
    const fields = { name: 'Sam', phone: '+966551234567' }

    async function ready() {
      setSearch('?mode=takeaway&branch=Main')
      api.openWebSession.mockResolvedValue(webContext())
      const view = renderHook(() => useOrderingSession())
      await waitFor(() => expect(view.result.current.loading).toBe(false))
      return view
    }

    it('sends the variant and add-ons as ids only', async () => {
      api.addItems.mockResolvedValue(order)
      const { result } = await ready()
      act(() => result.current.addToCart(item('PIZZA'), { variant: 'PIZZA-L', addons: ['CHEESE'] }))
      await act(async () => { await result.current.submitCart(fields) })
      expect(api.addItems.mock.calls[0][1]).toEqual([
        { item: 'PIZZA', qty: 1, comment: undefined, variant: 'PIZZA-L', addons: ['CHEESE'] },
      ])
    })

    it('sends the idempotency key and customer fields, then clears the cart', async () => {
      api.addItems.mockResolvedValue(order)
      const { result } = await ready()
      act(() => result.current.addToCart(item('TEA')))
      let ok = false
      await act(async () => { ok = await result.current.submitCart(fields) })
      expect(ok).toBe(true)
      const [session, payload, options] = api.addItems.mock.calls[0]
      expect(session).toBe('WEB-1')
      expect(payload).toEqual([{ item: 'TEA', qty: 1, comment: undefined }])
      expect(options.fields).toEqual(fields)
      expect(options.idempotencyKey).toEqual(expect.any(String))
      expect(result.current.cartCount).toBe(0)
      expect(localStorage.getItem(cartKey('WEB-1'))).toBeNull()
    })

    it('keeps the order extras for the status page after a full reload', async () => {
      api.addItems.mockResolvedValue({ ...order, invoice: 'INV-9', charges_total: 8, min_total: 30 })
      const first = await ready()
      act(() => first.result.current.addToCart(item('TEA')))
      await act(async () => { await first.result.current.submitCart(fields) })
      first.unmount()
      // Reload: the status read carries no charges.
      api.getStoredWebContext.mockReturnValue(webContext())
      api.getCurrentOrder.mockResolvedValue({ invoice: 'INV-9', items: [{ item_code: 'TEA', item_name: 'TEA', qty: 1, comment: null, rate: 10, amount: 10 }], grand_total: 18, billed: false })
      setSearch('?mode=takeaway&branch=Main&view=status')
      const view = renderHook(() => useOrderingSession())
      await waitFor(() => expect(view.result.current.order?.charges_total).toBe(8))
      expect(view.result.current.order?.min_total).toBe(30)
    })

    it('does not call the staff availability endpoint for a portal guest', async () => {
      api.addItems.mockResolvedValue(order)
      const { result } = await ready()
      act(() => result.current.addToCart(item('TEA')))
      await act(async () => { await result.current.submitCart(fields) })
      expect(getItemAvailability).not.toHaveBeenCalled()
    })

    it('reuses the key when the same cart is retried after a failure, and uses a new one when the cart changes', async () => {
      api.addItems.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      api.addItems.mockResolvedValue(order)
      const { result } = await ready()
      act(() => result.current.addToCart(item('TEA')))
      await act(async () => { await result.current.submitCart(fields) })
      expect(result.current.orderError?.kind).toBe('network')
      expect(result.current.cart.TEA).toBeDefined() // cart kept for the retry
      await act(async () => { await result.current.submitCart(fields) })
      act(() => result.current.addToCart(item('TEA')))
      await act(async () => { await result.current.submitCart(fields) })
      const keys = api.addItems.mock.calls.map((c) => c[2].idempotencyKey)
      expect(keys[1]).toBe(keys[0])
      expect(keys[2]).not.toBe(keys[0])
    })

    it('ignores a second submit while the first is pending (double tap)', async () => {
      let resolve!: (v: unknown) => void
      api.addItems.mockReturnValue(new Promise((r) => { resolve = r }))
      const { result } = await ready()
      act(() => result.current.addToCart(item('TEA')))
      let first!: Promise<boolean>
      let second!: boolean
      await act(async () => {
        first = result.current.submitCart(fields)
        second = await result.current.submitCart(fields)
      })
      expect(second).toBe(false)
      resolve(order)
      await act(async () => { await first })
      expect(api.addItems).toHaveBeenCalledTimes(1)
    })

    it('maps a server refusal to customer text and keeps the cart', async () => {
      api.addItems.mockRejectedValue({
        _server_messages: JSON.stringify([JSON.stringify({ message: 'The minimum order total is 40.0' })]),
      })
      const { result } = await ready()
      act(() => result.current.addToCart(item('TEA')))
      await act(async () => { await result.current.submitCart(fields) })
      expect(result.current.orderError?.message).toBe('The minimum order total is 40.0')
      expect(result.current.cartCount).toBe(1)
    })

    it('loads the status page with a full navigation', async () => {
      const { result } = await ready()
      vi.stubGlobal('location', { ...window.location, pathname: '/ury/order', search: '' })
      act(() => result.current.goToStatusPage())
      expect(navMock.load).toHaveBeenCalledWith('/ury/order?mode=takeaway&branch=Main&view=status')
    })

    it.each(['QR Table', 'QR Pickup', 'Kiosk', 'Table Tablet'])('repeats a %s order with the same key after a lost reply, a next round gets a new one', async (source) => {
      setSearch('?t=abc')
      api.bootstrap.mockResolvedValue({ ...webContext(`${source}-1`), source, table: 'T1' })
      api.addItems.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(order)
      const { result } = renderHook(() => useOrderingSession())
      await waitFor(() => expect(result.current.loading).toBe(false))
      act(() => result.current.addToCart(item('TEA')))
      await act(async () => { await result.current.submitCart() })
      await act(async () => { await result.current.submitCart() })
      act(() => result.current.addToCart(item('TEA')))
      await act(async () => { await result.current.submitCart() })
      const options = api.addItems.mock.calls.map((c) => c[2])
      expect(options[0]).toEqual({ idempotencyKey: expect.any(String) })
      expect(options[1]).toEqual(options[0])
      expect(options[2].idempotencyKey).not.toBe(options[0].idempotencyKey)
    })
  })

  describe('status page', () => {
    it('opens on the status screen for ?view=status with the stored session, without a new one', async () => {
      setSearch('?mode=takeaway&branch=Main&view=status')
      api.getStoredWebContext.mockReturnValue(webContext('WEB-9'))
      const { result } = renderHook(() => useOrderingSession())
      await waitFor(() => expect(result.current.loading).toBe(false))
      expect(result.current.screen).toBe('status')
      expect(api.openWebSession).not.toHaveBeenCalled()
    })

    it('Order again forgets the session and reloads the entry URL', async () => {
      setSearch('?mode=takeaway&branch=Main&view=status')
      api.getStoredWebContext.mockReturnValue(webContext('WEB-9'))
      localStorage.setItem(cartKey('WEB-9'), '[{"item":"TEA","qty":1}]')
      const { result } = renderHook(() => useOrderingSession())
      await waitFor(() => expect(result.current.loading).toBe(false))
      act(() => result.current.startNewOrder())
      expect(api.clearStoredContext).toHaveBeenCalled()
      expect(navMock.load).toHaveBeenCalledWith('/ury/order?mode=takeaway&branch=Main')
    })
  })
})
