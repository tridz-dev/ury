import { sessionStorageKey } from '../lib/cartStorage'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  openWebSession: vi.fn(),
  getStoredWebContext: vi.fn(),
  getStoredWebTarget: vi.fn(),
  getStoredContext: vi.fn(),
  getMenu: vi.fn(),
  getCurrentOrder: vi.fn(),
  findSentOrder: vi.fn(),
  getStatus: vi.fn(),
  keepSessionOpen: vi.fn(),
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
import { clearPendingOrder } from '../lib/idempotency'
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
    api.findSentOrder.mockResolvedValue({ invoice: null, items: [], grand_total: 0, billed: false, received: null })
    api.getStatus.mockResolvedValue({ session_status: 'Active', invoice: null })
    localStorage.clear()
    sessionStorage.clear()
    ;['WEB-1', 'WEB-2', 'QR-1', 'QR-2'].forEach(clearPendingOrder)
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

    it('keeps the key until an order is answered, also for a changed cart', async () => {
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
      expect(keys[2]).toBe(keys[0])
      act(() => result.current.addToCart(item('TEA')))
      await act(async () => { await result.current.submitCart(fields) })
      expect(api.addItems.mock.calls[3][2].idempotencyKey).not.toBe(keys[0])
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

  describe('an order whose reply was lost', () => {
    type Line = { item: string; qty: number; comment?: string }
    const same = (a: Line[], b: Line[]) => JSON.stringify(a) === JSON.stringify(b)

    /** A server that keeps a key once, as add_customer_items does. `lose` drops that many replies. */
    function server(opts: { lose?: number; arrive?: boolean } = {}) {
      let lose = opts.lose ?? 1
      const placed: { key: string; lines: Line[] }[] = []
      const order = () => ({
        invoice: placed.length ? 'INV-1' : null,
        items: placed.flatMap((p) => p.lines.map((l) => ({ item_code: l.item, item_name: l.item, qty: l.qty, comment: null, rate: 10, amount: 10 }))),
        grand_total: 10, billed: false,
      })
      const place = (key: string, lines: Line[]) => {
        const last = placed[placed.length - 1]
        if (last?.key !== key) placed.push({ key, lines })
        else if (!same(last.lines, lines)) throw Object.assign(new Error('This idempotency key was already used for a different order'), { httpStatus: 417 })
      }
      api.addItems.mockImplementation(async (_s: string, lines: Line[], o: { idempotencyKey: string }) => {
        if (lose > 0) {
          lose--
          if (opts.arrive !== false) place(o.idempotencyKey, lines)
          throw new TypeError('Failed to fetch')
        }
        place(o.idempotencyKey, lines)
        return order()
      })
      api.findSentOrder.mockImplementation(async (_s: string, key: string, lines: Line[]) => {
        const last = placed[placed.length - 1]
        return { ...order(), received: last?.key !== key ? null : same(last.lines, lines) ? 'same' : 'different' }
      })
      api.getCurrentOrder.mockImplementation(async () => order())
      return { placed, place }
    }
    const offline = () => api.findSentOrder.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const qr = (session = 'QR-1') => ({ ...webContext(session), source: 'QR Table', table: 'T1', order_type: 'Dine In' })

    async function open(ctx: OrderingContext) {
      if (ctx.source === 'Web') {
        setSearch('?mode=takeaway&branch=Main')
        api.openWebSession.mockResolvedValue(ctx)
      } else {
        setSearch('?t=abc')
        api.bootstrap.mockResolvedValue(ctx)
      }
      const view = renderHook(() => useOrderingSession())
      await waitFor(() => expect(view.result.current.loading).toBe(false))
      return view
    }
    const submit = async (result: { current: ReturnType<typeof useOrderingSession> }) => {
      let ok = false
      await act(async () => { ok = await result.current.submitCart() })
      return ok
    }

    it('is a success at once when the server can be asked', async () => {
      const { placed } = server()
      const { result } = await open(qr())
      act(() => result.current.addToCart(item('TEA')))
      expect(await submit(result)).toBe(true)
      expect(result.current.error).toBeNull()
      expect(result.current.cartCount).toBe(0)
      expect(placed).toHaveLength(1)
    })

    it.each([['QR', qr()], ['portal', webContext()]])('is shown, not sent again, when the %s cart was changed since', async (_n, ctx) => {
      const { placed } = server()
      offline()
      const { result } = await open(ctx as OrderingContext)
      act(() => result.current.addToCart(item('TEA')))
      expect(await submit(result)).toBe(false)
      act(() => result.current.addToCart(item('TEA')))
      act(() => result.current.addToCart(item('CAKE', 25)))
      expect(await submit(result)).toBe(false)
      expect(placed).toHaveLength(1)
      expect(result.current.screen).toBe('status')
      expect(result.current.receivedNotice).toBe('cart-kept')
      expect(result.current.order?.invoice).toBe('INV-1')
      expect(result.current.cartItems.map((l) => [l.item.item, l.qty])).toEqual([['TEA', 1], ['CAKE', 1]])
      // The guest clearly orders more: a second round with only the new dishes.
      expect(await submit(result)).toBe(true)
      expect(placed.map((p) => p.lines.map((l) => [l.item, l.qty]))).toEqual([[['TEA', 1]], [['TEA', 1], ['CAKE', 1]]])
      expect(placed[1].key).not.toBe(placed[0].key)
    })

    it('cannot arrive late next to the changed cart', async () => {
      const { placed, place } = server({ arrive: false })
      const { result } = await open(qr())
      act(() => result.current.addToCart(item('TEA')))
      expect(await submit(result)).toBe(false)
      const [, late, { idempotencyKey }] = api.addItems.mock.calls[0]
      act(() => result.current.addToCart(item('CAKE', 25)))
      expect(await submit(result)).toBe(true)
      expect(() => place(idempotencyKey, late)).toThrow()
      expect(placed).toHaveLength(1)
    })

    it('is recognised when it arrives between the question and the changed cart', async () => {
      const { placed, place } = server({ arrive: false })
      const { result } = await open(qr())
      act(() => result.current.addToCart(item('TEA')))
      await submit(result)
      const [, late, { idempotencyKey }] = api.addItems.mock.calls[0]
      const send = api.addItems.getMockImplementation()!
      api.addItems.mockImplementationOnce(async (...args: unknown[]) => { place(idempotencyKey, late); return send(...args) })
      act(() => result.current.addToCart(item('CAKE', 25)))
      expect(await submit(result)).toBe(false)
      expect(placed).toHaveLength(1)
      expect(result.current.receivedNotice).toBe('cart-kept')
      expect(result.current.cartItems.map((l) => l.item.item)).toEqual(['CAKE'])
    })

    it('is shown after a reload of the QR page, in the same session', async () => {
      const { placed } = server()
      offline()
      const first = await open(qr())
      act(() => first.result.current.addToCart(item('TEA')))
      await submit(first.result)
      first.unmount()
      api.getStoredContext.mockReturnValue(qr())
      const second = await open(qr('QR-2'))
      expect(second.result.current.context?.session).toBe('QR-1')
      expect(second.result.current.screen).toBe('status')
      expect(second.result.current.receivedNotice).toBe('received')
      expect(second.result.current.order?.invoice).toBe('INV-1')
      expect(second.result.current.cartCount).toBe(0)
      expect(placed).toHaveLength(1)
      // Answered now: the next reload opens a session as always.
      second.unmount()
      const third = await open(qr('QR-2'))
      expect(third.result.current.context?.session).toBe('QR-2')
    })

    it('that never arrived gives the cart back after a reload, and is sent once', async () => {
      const { placed } = server({ arrive: false })
      const first = await open(qr())
      act(() => first.result.current.addToCart(item('TEA'), { comment: 'hot' }))
      await submit(first.result)
      first.unmount()
      api.getStoredContext.mockReturnValue(qr())
      const { result } = await open(qr('QR-2'))
      expect(result.current.screen).toBe('menu')
      expect(result.current.cart.TEA).toMatchObject({ qty: 1, comment: 'hot' })
      expect(await submit(result)).toBe(true)
      expect(placed).toHaveLength(1)
    })

    it.each([
      ['New Order on a QR page', () => qr(), 'resetSession'],
      ['Order again on the web', () => webContext(), 'startNewOrder'],
    ] as const)('%s asks first: shows it when it arrived, else closes the session', async (_name, ctx, action) => {
      for (const arrive of [true, false]) {
        server({ arrive })
        offline()
        const { result, unmount } = await open(ctx())
        act(() => result.current.addToCart(item('TEA')))
        await submit(result)
        api.clearStoredContext.mockClear()
        await act(async () => { await result.current[action]() })
        expect(api.findSentOrder.mock.lastCall?.[3]).toBe(true)
        expect(api.clearStoredContext).toHaveBeenCalledTimes(arrive ? 0 : 1)
        if (arrive) expect([result.current.screen, result.current.receivedNotice]).toEqual(['status', 'received'])
        unmount()
        clearPendingOrder(ctx().session)
      }
    })

    describe('and pickup was then changed to delivery', () => {
      async function switchMode(opts: { arrive: boolean }) {
        const { placed } = server(opts)
        offline()
        const first = await open(webContext())
        act(() => first.result.current.addToCart(item('TEA')))
        await submit(first.result)
        first.unmount()
        api.getStoredContext.mockReturnValue(webContext())
        api.getStoredWebTarget.mockReturnValue('Main')
        api.openWebSession.mockClear().mockResolvedValue(webContext('WEB-2', 'Delivery'))
        setSearch('?mode=delivery&branch=Main')
        const view = renderHook(() => useOrderingSession())
        await waitFor(() => expect(view.result.current.loading).toBe(false))
        return { placed, result: view.result }
      }

      it('shows the pickup order that arrived, and opens no delivery session', async () => {
        const { placed, result } = await switchMode({ arrive: true })
        expect(result.current.context?.session).toBe('WEB-1')
        expect(result.current.screen).toBe('status')
        expect(result.current.receivedNotice).toBe('received')
        expect(result.current.cartCount).toBe(0)
        expect(api.openWebSession).not.toHaveBeenCalled()
        // The address says pickup again, so a reload stays with this order.
        expect(navMock.replaceSearch).toHaveBeenCalledWith('?mode=takeaway&branch=Main')
        expect(placed).toHaveLength(1)
      })

      it('goes on to delivery when it did not arrive', async () => {
        const { result } = await switchMode({ arrive: false })
        expect(result.current.context?.session).toBe('WEB-2')
        expect(result.current.screen).toBe('menu')
        // The old session was closed with that answer; a late order has nowhere to land.
        expect(api.findSentOrder.mock.lastCall?.[3]).toBe(true)
      })

      it('does not start another order while the server cannot be asked', async () => {
        server()
        offline()
        const first = await open(webContext())
        act(() => first.result.current.addToCart(item('TEA')))
        await submit(first.result)
        first.unmount()
        api.getStoredContext.mockReturnValue(webContext())
        api.openWebSession.mockClear()
        offline()
        setSearch('?mode=delivery&branch=Main')
        const { result } = renderHook(() => useOrderingSession())
        await waitFor(() => expect(result.current.loading).toBe(false))
        expect(result.current.error).toBeTruthy()
        expect(api.openWebSession).not.toHaveBeenCalled()
      })
    })

    it('does not hold on to a session that has ended, nor to one of another link', async () => {
      server({ arrive: false })
      const first = await open(qr())
      act(() => first.result.current.addToCart(item('TEA')))
      await submit(first.result)
      first.unmount()
      api.getStoredContext.mockReturnValue(qr())
      setSearch('?t=other')
      api.bootstrap.mockResolvedValue(qr('QR-2'))
      const other = renderHook(() => useOrderingSession())
      await waitFor(() => expect(other.result.current.context?.session).toBe('QR-2'))
      other.unmount()
      api.getMenu.mockRejectedValueOnce(Object.assign(new Error('Ordering session expired.'), { httpStatus: 403 }))
      const ended = await open(qr('QR-2'))
      expect(ended.result.current.context?.session).toBe('QR-2')
      expect(ended.result.current.error).toBeNull()
    })
  })

  describe('a session that runs out while the guest is still there', () => {
    const MINUTE = 60_000
    const qr = (session = 'QR-1') => ({ ...webContext(session), source: 'QR Table', table: 'T1', order_type: 'Dine In' })
    const refusal = (error_code: string) => Object.assign(new Error('Please rescan the QR code.'), { httpStatus: 403, error_code })
    const sources = [['QR', () => qr('QR-1'), () => qr('QR-2')], ['web', () => webContext('WEB-1'), () => webContext('WEB-2')]] as const

    /** Sessions end `idle` minutes after the last POST that used them, as on the server. */
    function server(...contexts: OrderingContext[]) {
      const ends: Record<string, number> = {}
      const closed = new Set<string>()
      const check = (s: string) => {
        if (closed.has(s)) throw refusal('SESSION_CLOSED')
        if (Date.now() > ends[s]) throw refusal('SESSION_EXPIRED')
      }
      /** A POST. Frappe undoes what a GET writes, so reads leave the end where it was. */
      const use = (s: string) => {
        check(s)
        ends[s] = Date.now() + 30 * MINUTE
      }
      const open = async () => {
        const ctx = contexts.shift()!
        ends[ctx.session] = Date.now() + 30 * MINUTE
        return ctx
      }
      api.bootstrap.mockImplementation(open)
      api.openWebSession.mockImplementation(open)
      api.getMenu.mockImplementation(async (s: string) => { check(s); return { items: [item('TEA'), item('CAKE', 25)], modified_time: null, name: null } })
      api.keepSessionOpen.mockImplementation(async (s: string) => { use(s); return { session_status: 'Active', invoice: null } })
      api.addItems.mockImplementation(async (s: string) => { use(s); return { invoice: `INV-${s}`, items: [], grand_total: 10, billed: false } })
      return { closed, expire: (s: string) => { ends[s] = 0 } }
    }
    async function page(source: string) {
      setSearch(source === 'QR' ? '?t=abc' : '?mode=takeaway&branch=Main')
      const view = renderHook(() => useOrderingSession())
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(view.result.current.loading).toBe(false)
      act(() => view.result.current.addToCart(item('TEA')))
      return view
    }
    const touch = () => act(async () => { window.dispatchEvent(new Event('pointerdown')) })
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    const submit = async (result: { current: ReturnType<typeof useOrderingSession> }) => {
      let ok = false
      await act(async () => { ok = await result.current.submitCart() })
      return ok
    }

    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    it.each(sources)('a %s guest who reads the menu for 50 minutes can still order', async (source, first) => {
      server(first())
      const { result } = await page(source)
      for (let i = 0; i < 100; i++) {
        await pass(MINUTE / 2)
        await touch()
      }
      // At most one quiet request in five minutes, however often the guest taps.
      expect(api.keepSessionOpen.mock.calls.length).toBeLessThanOrEqual(10)
      expect(await submit(result)).toBe(true)
    })

    it('asks nothing while nobody touches the page', async () => {
      server(qr())
      await page('QR')
      await pass(29 * MINUTE)
      expect(api.keepSessionOpen).not.toHaveBeenCalled()
    })

    it.each([
      ['closed', { closed: true }],
      ['paid', { status: { session_status: 'Active', invoice: 'INV', submitted: true } }],
    ])('leaves a session that was %s alone', async (_n, how) => {
      const state = server(qr())
      const { result } = await page('QR')
      if ('closed' in how) state.closed.add('QR-1')
      else api.keepSessionOpen.mockResolvedValue(how.status)
      for (let i = 0; i < 4; i++) {
        await pass(6 * MINUTE)
        await touch()
      }
      expect(api.keepSessionOpen).toHaveBeenCalledTimes(1)
      expect(result.current.error).toBeNull()
    })

    it.each(sources)('an expired %s session keeps the cart, and one more tap sends it', async (source, first, second) => {
      const state = server(first(), second())
      const { result } = await page(source)
      state.expire(first().session)
      expect(await submit(result)).toBe(false)
      expect(result.current.context?.session).toBe(second().session)
      expect(result.current.cartCount).toBe(1)
      expect(result.current.error).toMatch(/tap again to send/)
      if (source === 'web') {
        expect(result.current.orderError).toMatchObject({ kind: 'session-expired', retryable: true })
        expect(localStorage.getItem(cartKey('WEB-1'))).toBeNull()
        expect(JSON.parse(localStorage.getItem(cartKey('WEB-2'))!)).toHaveLength(1)
      }
      expect(await submit(result)).toBe(true)
      expect(api.addItems.mock.calls.map((c) => c[0])).toEqual([first().session, second().session])
      expect(result.current.cartCount).toBe(0)
    })

    it('a closed session is not replaced, and the cart stays', async () => {
      const state = server(qr(), qr('QR-2'))
      const { result } = await page('QR')
      state.closed.add('QR-1')
      expect(await submit(result)).toBe(false)
      expect(api.bootstrap).toHaveBeenCalledTimes(1)
      expect(result.current.context?.session).toBe('QR-1')
      expect(result.current.cartCount).toBe(1)
      // No "try again": the page offers a new order instead.
      expect([result.current.closed, result.current.error]).toEqual([true, null])
      await act(async () => result.current.resetSession({ another: true }))
      await pass(1)
      expect([result.current.closed, result.current.context?.session, result.current.cartCount]).toEqual([false, 'QR-2', 0])
    })

    it('keeps the cart when the new session cannot be opened', async () => {
      const state = server(qr())
      const { result } = await page('QR')
      state.expire('QR-1')
      api.bootstrap.mockRejectedValue(new TypeError('Failed to fetch'))
      expect(await submit(result)).toBe(false)
      expect([result.current.cartCount, result.current.error, result.current.submitting]).toEqual([1, 'Failed to fetch', false])
    })

    it('shows an order that arrived before the session expired instead of sending it again', async () => {
      const state = server(qr(), qr('QR-2'))
      const { result } = await page('QR')
      api.addItems.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      api.findSentOrder.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await submit(result)
      state.expire('QR-1')
      api.findSentOrder.mockResolvedValue({ invoice: 'INV-1', items: [], grand_total: 10, billed: false, received: 'same', session_expired: true })
      expect(await submit(result)).toBe(false)
      expect([result.current.screen, result.current.receivedNotice, result.current.cartCount]).toEqual(['status', 'received', 0])
      expect(api.addItems).toHaveBeenCalledTimes(1)
      expect(api.bootstrap).toHaveBeenCalledTimes(1)
    })

    it('a web page reloaded after its session expired opens a new one with the same cart', async () => {
      const state = server(webContext('WEB-1'), webContext('WEB-2'))
      const first = await page('web')
      first.unmount()
      state.expire('WEB-1')
      api.getStoredWebContext.mockReturnValue(webContext('WEB-1'))
      const { result } = renderHook(() => useOrderingSession())
      await pass(1)
      expect([result.current.context?.session, result.current.cartCount, result.current.error]).toEqual(['WEB-2', 1, null])
    })

    it('and shows an order that had arrived, instead of keeping it in the cart', async () => {
      const state = server(webContext('WEB-1'), webContext('WEB-2'))
      const first = await page('web')
      api.addItems.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      api.findSentOrder.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await submit(first.result)
      first.unmount()
      state.expire('WEB-1')
      api.getStoredWebContext.mockReturnValue(webContext('WEB-1'))
      api.findSentOrder.mockResolvedValue({ invoice: 'INV-1', items: [], grand_total: 10, billed: false, received: 'same', session_expired: true })
      const { result } = renderHook(() => useOrderingSession())
      await pass(1)
      expect([result.current.screen, result.current.order?.invoice, result.current.cartCount]).toEqual(['status', 'INV-1', 0])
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
