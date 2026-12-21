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
    expect(JSON.parse(localStorage.getItem('ury_order_cart:WEB-1')!)).toHaveLength(2)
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
      'ury_order_cart:WEB-1',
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
    expect(localStorage.getItem('ury_order_cart:QR-1')).toBeNull()
  })
})
