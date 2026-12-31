import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Only the server and the router are replaced here, so these tests cover the whole way from reply to screen. */
type Row = Record<string, unknown>
const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  warn: vi.fn(),
  printOrder: vi.fn(),
  bills: [] as Record<string, unknown>[],
  /** Paid online by bill; a bill that is not in here is left out of the reply, as the server does when it cannot tell. */
  paid: {} as Record<string, number>,
  totals: { payable: 204, paid_online: 0 } as Record<string, unknown>,
  /** Makes the check of the online payments hang. */
  hang: false,
  ordersHang: false,
  /** One entry holds the next request of that name until it is called with the reply. */
  held: {} as Record<string, Array<(reply: unknown) => void> | undefined>,
  itemsFail: false,
  totalsFail: [] as string[],
  occupied: 1,
  /** Other tables of the room, all free as far as the table itself says. */
  others: [] as Record<string, unknown>[],
  calls: [] as string[],
  context: { current: null as unknown },
}))

vi.mock('react-router-dom', () => ({
  useNavigate: () => h.navigate,
  useParams: () => ({ table: 'T1' }),
  useLocation: () => ({ pathname: '/table/T1' }),
}))
vi.mock('@ury/ui', async () => {
  const actual = await vi.importActual<typeof import('@ury/ui')>('@ury/ui')
  return { ...actual, showToast: { success: vi.fn(), error: vi.fn(), warning: h.warn } }
})
vi.mock('@ury/core', async () => ({
  ...(await vi.importActual<typeof import('@ury/core')>('@ury/core')),
  formatCurrency: (n: number) => `₹${n}`,
  subscribeTableOccupancy: () => () => undefined,
  call: {
    post: vi.fn().mockResolvedValue({}),
    get: vi.fn(async (method: string, args: { status?: string; invoice?: string; table?: string }) => {
      const name = method.split('.').pop()!
      h.calls.push(name)
      if (h.held[name]) return new Promise((resolve) => h.held[name]!.push(resolve))
      if (name === 'get_payment_totals' && h.totalsFail.includes(args.invoice ?? '')) throw new Error('not your bill')
      if (name === 'getPosInvoice') {
        if (h.hang) return new Promise(() => undefined)
        const printed = args.status === 'Draft' ? 1 : 0
        const data = h.bills
          .filter((bill) => bill.invoice_printed === printed)
          .map((bill) => ({ name: bill.name, ...(String(bill.name) in h.paid && { paid_online: h.paid[String(bill.name)] }) }))
        return { message: { data, next: false } }
      }
      if (name === 'get_payment_totals') {
        if (h.hang) return new Promise(() => undefined)
        // The real server looks for the bill on this table and otherwise answers for a new, empty one.
        const row = h.bills.find((bill) => bill.name === args.invoice)
        if (row && row.restaurant_table !== args.table) return { message: { payable: 0, paid_online: 0 } }
        const other = args.invoice !== 'A' && h.bills.find((bill) => bill.name === args.invoice)
        return { message: other ? { payable: other.grand_total, paid_online: h.paid[String(other.name)] } : h.totals }
      }
      if (name === 'getPosInvoiceItems') {
        return { message: [[{ name: 'r1', item_name: 'Lamb Kofta', qty: 2, rate: 42, amount: 84 }], []] }
      }
      return {}
    }),
  },
  db: {
    getDocList: vi.fn(async (doctype: string) => {
      h.calls.push(doctype)
      if (doctype !== 'POS Invoice') return []
      if (h.held[doctype]) return new Promise((resolve) => h.held[doctype]!.push(resolve))
      if (h.ordersHang) return new Promise(() => undefined)
      return h.bills
    }),
  },
}))
vi.mock('../operations', () => ({ OperationalTools: () => null }))
vi.mock('../lib/print', () => ({ printOrder: h.printOrder }))
vi.mock('../lib/cancel-api', () => ({ canCancelOrder: vi.fn().mockResolvedValue(true), cancelOrder: vi.fn() }))
vi.mock('../lib/table-api', async () => ({
  ...(await vi.importActual<typeof import('../lib/table-api')>('../lib/table-api')),
  getRooms: vi.fn().mockResolvedValue([{ name: 'Hall', branch: 'Main' }]),
  getTables: vi.fn(async () => {
    h.calls.push('getTables')
    return [...h.others, { name: 'T1', occupied: h.occupied, latest_invoice_time: null, is_take_away: 0, restaurant_room: 'Hall', table_shape: 'Square' }]
  }),
}))
vi.mock('../hooks/useCaptainContext', () => {
  const value = {
    context: { user: 'me', pos_profile: { name: 'POS', remove_items: false } },
    capabilities: { canTakeTableOrders: true, canTakeawayOrder: true, canAccessOtherCaptainsTables: false },
    branch: 'Main',
    rooms: [{ name: 'Hall', branch: 'Main' }],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }
  return { useCaptainContext: () => value }
})
vi.mock('../hooks/useTableOrderContext', () => ({ useTableOrderContext: () => h.context.current }))

import OrderPage from './Order'
import TablesPage from './Tables'
import { useServeStore } from '../store/serve-store'

const bill = (name: string, total: number, more: Row = {}): Row => ({
  name,
  creation: '2026-12-31 10:00:00',
  restaurant_table: 'T1',
  custom_merged_tables: null,
  waiter: 'me',
  grand_total: total,
  rounded_total: total,
  invoice_printed: 0,
  ...more,
})
const newOrder = () => {
  const current = h.context.current as { context: { order: unknown }; alreadyOrderedLines: unknown[] }
  current.context.order = null
  current.alreadyOrderedLines = []
  useServeStore.setState({ orderId: null, isUpdatingOrder: false, activeOrders: [] } as never)
}
const card = () => screen.findByRole('button', { name: /^T1,/ })
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const count = (name: string) => h.calls.filter((call) => call === name).length

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  h.navigate.mockReset()
  h.warn.mockReset()
  h.printOrder.mockReset().mockResolvedValue('network')
  h.calls = []
  h.hang = false
  h.ordersHang = false
  h.held = {}
  h.itemsFail = false
  h.totalsFail = []
  h.occupied = 1
  h.others = []
  h.bills = [bill('A', 204)]
  h.paid = { A: 0 }
  h.totals = { payable: 204, paid_online: 0 }
  const permissions = { view: true, modify: true, reduce_items: true, remove_items: true, print_bill: true, cancel: true }
  h.context.current = {
    context: { table: { name: 'T1' }, order: { ...bill('A', 204), items: [], waiter: 'me' }, assignment: null, permissions },
    permissions,
    isContextLoading: false,
    contextError: null,
    isOrderReady: true,
    alreadyOrderedLines: [
      { uniqueId: '1', id: 'soup', name: 'Soup', price: 204, baseQty: 1, curQty: 1, delta: 0, confirmedQty: 1 },
    ],
    newOrChangedLines: [],
    reductionPendingLines: [],
    refetchContext: vi.fn(),
    refreshContext: vi.fn().mockResolvedValue(null),
  }
  useServeStore.setState({
    posProfile: { name: 'POS', branch: 'Main' },
    orderId: 'A',
    isUpdatingOrder: true,
    menuItems: [{ id: 'soup', item: 'soup', item_name: 'Soup', name: 'Soup', price: 204, image: '/files/soup.jpg', course: '' }],
    fetchMenuItems: vi.fn(),
  } as never)
})
afterEach(() => vi.useRealTimers())

describe('S1: a guest pays online while the screen is open', () => {
  it('Tables shows it within 30 seconds and reads only the bills for that', async () => {
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹204'))
    h.paid = { A: 204 }
    h.calls = []
    await wait(30_000)
    expect(await card()).toHaveTextContent('₹0')
    expect(screen.getByText('Paid online')).toBeInTheDocument()
    expect(count('getTables')).toBe(0)
    expect(h.calls.length).toBeLessThanOrEqual(3)
  })

  it('Order shows it within 30 seconds', async () => {
    render(<OrderPage />)
    expect(await screen.findAllByText('₹204')).not.toHaveLength(0)
    h.totals = { payable: 204, paid_online: 184 }
    await wait(30_000)
    expect(screen.getByTestId('order-totals')).toHaveTextContent('Left to pay₹20')
  })

  it.each([
    ['Tables', TablesPage, 'getPosInvoice'],
    ['Order', OrderPage, 'get_payment_totals'],
  ])('%s asks again on focus, and not while it is hidden', async (_name, Page, request) => {
    render(<Page />)
    await wait(2_000)
    h.calls = []
    act(() => void window.dispatchEvent(new Event('focus')))
    await wait(0)
    expect(count(request)).toBeGreaterThan(0)

    await wait(1_100)
    h.calls = []
    act(() => void window.dispatchEvent(new Event('online')))
    await wait(0)
    expect(count(request)).toBeGreaterThan(0)

    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    h.calls = []
    await wait(120_000)
    expect(count(request)).toBe(0)
    hidden.mockRestore()
  })

  it('says the amount is not checked when a later check fails', async () => {
    h.paid = { A: 184 }
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹20'))
    h.hang = true
    await wait(45_000)
    expect(await card()).toHaveTextContent('Online payment not checked')
  })
})

describe('a refresh of the orders fails', () => {
  it('Tables keeps no old amount as checked', async () => {
    h.paid = { A: 184 }
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹20'))
    const { db } = await import('@ury/core')
    vi.mocked(db.getDocList).mockRejectedValueOnce(new Error('offline'))
    await wait(30_000)
    expect(await card()).toHaveTextContent('Online payment not checked')
    expect(screen.getByText(/Do not take payment yet/)).toBeInTheDocument()
  })

  it('N4: Tables does the same when the list never answers', async () => {
    h.paid = { A: 184 }
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹20'))
    h.ordersHang = true
    await wait(41_000)
    expect(await card()).toHaveTextContent('Online payment not checked')
    expect(screen.getByText(/Do not take payment yet/)).toBeInTheDocument()
  })
})

describe('answers that arrive late', () => {
  const focus = () => act(() => void window.dispatchEvent(new Event('focus')))
  const lists = (paid: number) => ({ message: { data: [{ name: 'A', paid_online: paid }], next: false } })

  it('N5: Tables uses a check that takes longer than the time between two refreshes', async () => {
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹204'))
    h.held.getPosInvoice = []
    await wait(1_100)
    focus()
    await wait(1_100)
    focus()
    await wait(0)
    await act(async () => h.held.getPosInvoice!.slice(0, 2).forEach((answer) => answer(lists(204))))
    expect(await card()).toHaveTextContent('T1₹0')
  })

  it('Tables does not put an older online payment over a newer one', async () => {
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹204'))
    h.held.getPosInvoice = []
    await wait(1_100)
    focus()
    await wait(1_100)
    focus()
    await wait(0)
    const [older, newer] = [h.held.getPosInvoice!.slice(0, 2), h.held.getPosInvoice!.slice(2)]
    expect(newer).toHaveLength(2)
    await act(async () => newer.forEach((answer) => answer(lists(184))))
    await act(async () => older.forEach((answer) => answer(lists(0))))
    expect(await card()).toHaveTextContent('₹20left to pay')
  })

  it('Tables does not put an older list of orders over a newer one', async () => {
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹204'))
    h.held['POS Invoice'] = []
    await wait(1_100)
    focus()
    await wait(1_100)
    focus()
    await wait(0)
    const [older, newer] = h.held['POS Invoice']!
    await act(async () => newer([bill('A', 300)]))
    await act(async () => older([bill('A', 204)]))
    expect(await card()).toHaveTextContent('T1₹300')
  })

  it('Order does not put an older amount over a newer one, and uses a slow one', async () => {
    render(<OrderPage />)
    await wait(1_100)
    h.held.get_payment_totals = []
    focus()
    await wait(1_100)
    focus()
    await wait(1_100)
    focus()
    await wait(0)
    const [first, second, third] = h.held.get_payment_totals!
    await act(async () => first({ message: { payable: 204, paid_online: 4 } }))
    expect(screen.getByTestId('order-totals')).toHaveTextContent('Left to pay₹200')
    await act(async () => third({ message: { payable: 204, paid_online: 184 } }))
    await act(async () => second({ message: { payable: 204, paid_online: 0 } }))
    expect(screen.getByTestId('order-totals')).toHaveTextContent('Left to pay₹20')
  })
})

describe('S2: more than one open bill on a table', () => {
  it.each([
    ['split', {}],
    ['printed', { invoice_printed: 1 }],
  ])('shows both and never says paid while one is unpaid (%s)', async (_name, more) => {
    h.bills = [bill('A', 60, more), bill('B', 40, { creation: '2026-12-31 11:00:00' })]
    h.paid = { A: 0, B: 40 }
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹60left to pay'))
    expect(await card()).toHaveTextContent('₹60Not paid')
    expect(await card()).toHaveTextContent('₹0Paid online')
    expect(await card()).toHaveTextContent('Part paid online')
  })

  it('says paid once every bill is', async () => {
    h.bills = [bill('A', 60), bill('B', 40)]
    h.paid = { A: 60, B: 40 }
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent(/T1₹0/))
  })

  it('is not checked when one of the bills is not', async () => {
    h.bills = [bill('A', 60), bill('B', 40)]
    h.paid = { B: 40 }
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹60Online payment not checked'))
    expect(await card()).toHaveTextContent('T1₹60')
  })

  it('opens and names the captain of the order the server opens, not of an older printed bill', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    h.bills = [
      bill('OLD', 60, { invoice_printed: 1, waiter: 'other', creation: '2026-12-31 12:00:00' }),
      bill('FIRST', 30, { waiter: 'other', creation: '2026-12-31 10:00:00' }),
      bill('NEW', 40, { creation: '2026-12-31 11:00:00' }),
    ]
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('You'))
    await user.click(await card())
    expect(h.navigate).toHaveBeenCalledWith('/table/T1')
  })

  it('Order says that another bill is open', async () => {
    h.bills = [bill('A', 204), bill('B', 60)]
    h.paid = { A: 204, B: 0 }
    h.totals = { payable: 204, paid_online: 204 }
    render(<OrderPage />)
    expect(await screen.findByText('Another bill is still open on this table. Left to pay on it: ₹60.')).toBeInTheDocument()
    expect(screen.getByText('Left to pay, all bills of this table').parentElement).toHaveTextContent('₹60')
    expect(screen.queryByText(/starts a new bill/)).not.toBeInTheDocument()
  })

  it('N2: Order does not say that nothing is left while the other bills are not read', async () => {
    h.totals = { payable: 204, paid_online: 204 }
    h.ordersHang = true
    render(<OrderPage />)
    await waitFor(() => expect(screen.getByTestId('order-totals')).toHaveTextContent('Paid online₹204'))
    expect(screen.queryByText('Left to pay')).not.toBeInTheDocument()
    expect(screen.getByText('Checking for other bills on this table…')).toBeInTheDocument()
    await wait(10_000)
    expect(screen.getByText(/Could not check if another bill is open/)).toBeInTheDocument()
    expect(screen.queryByText('Checking for other bills on this table…')).not.toBeInTheDocument()
  })

  it('Order never takes another bill as unpaid when it could not be checked', async () => {
    h.bills = [bill('A', 204), bill('B', 60)]
    h.totals = { payable: 204, paid_online: 204 }
    h.totalsFail = ['B']
    h.paid = { A: 204 }
    render(<OrderPage />)
    expect(await screen.findByText(/Left to pay on it: ₹60/)).toHaveTextContent('Another bill')
    expect(screen.getByText(/Do not take payment yet/)).toBeInTheDocument()
    expect(screen.getByTestId('other-bill')).toHaveTextContent('Online payment not checked')
  })

  it('N6: Order finds a bill that names this table only as a merged one, and no table with a similar name', async () => {
    h.bills = [
      bill('A', 204),
      bill('B', 60, { restaurant_table: 'T2', custom_merged_tables: 'T1', invoice_printed: 1 }),
      bill('C', 70, { restaurant_table: 'T3', custom_merged_tables: 'T11' }),
    ]
    h.paid = { A: 0, B: 0, C: 0 }
    render(<OrderPage />)
    expect(await screen.findByText('Another bill is still open on this table. Left to pay on it: ₹60.')).toBeInTheDocument()
    expect(screen.getAllByTestId('other-bill')).toHaveLength(1)
  })

  describe('a table with a printed bill is not free', () => {
    const free = (name: string, more: Row = {}) => ({ name, occupied: 0, restaurant_room: 'Hall', table_shape: 'Square', ...more })

    it('is not offered to merge with', async () => {
      h.occupied = 0
      h.others = [free('T2'), free('T3')]
      h.bills = [bill('OLD', 84, { invoice_printed: 1, restaurant_table: 'T2' })]
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      render(<TablesPage />)
      await waitFor(async () => expect(await screen.findByRole('button', { name: /^T2,/ })).toHaveTextContent('₹84'))
      await user.click(within(await card()).getByRole('button', { name: 'Table actions' }))
      await user.click(await screen.findByRole('button', { name: 'Merge tables' }))
      const dialog = await screen.findByRole('dialog')
      expect(await within(dialog).findByText('T3')).toBeInTheDocument()
      expect(within(dialog).queryByText('T2')).not.toBeInTheDocument()
    })

    it('stays on the floor when it is disabled', async () => {
      h.others = [free('T2', { disabled: 1 }), free('T3', { disabled: 1 })]
      h.bills = [bill('OLD', 84, { invoice_printed: 1, restaurant_table: 'T2' })]
      render(<TablesPage />)
      expect(await screen.findByRole('button', { name: 'T2, Bill printed' })).toHaveTextContent('₹84')
      expect(screen.queryByRole('button', { name: /^T3,/ })).not.toBeInTheDocument()
    })
  })

  describe('a printed bill that is not paid, and no order', () => {
    beforeEach(() => {
      h.bills = [bill('OLD', 84, { invoice_printed: 1 })]
      h.paid = { OLD: 0 }
    })

    it('Tables shows its amount, also when the table is free again', async () => {
      h.occupied = 0
      render(<TablesPage />)
      await waitFor(async () => expect(await card()).toHaveTextContent('₹84'))
      expect(await card()).toHaveTextContent('Bill printed')
    })

    it('N1: a bill that arrives late leaves the page and an open dish alone', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      newOrder()
      h.held['POS Invoice'] = []
      render(<OrderPage />)
      await user.click(await screen.findByRole('button', { name: /^Soup/ }))
      expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-pressed', 'true')
      await act(async () => h.held['POS Invoice']!.forEach((answer) => answer(h.bills)))
      expect(await screen.findByText(/Another bill is still open/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-pressed', 'true')
      // In the footer, so nothing above it moves when it arrives.
      expect(screen.getByTestId('order-footer')).toContainElement(screen.getByText(/Another bill is still open/))
    })

    it('Order shows the bill with its dishes and says that a new order starts a new bill', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      newOrder()
      render(<OrderPage />)
      await user.click(await screen.findByRole('button', { name: 'Order' }))
      const other = await screen.findByTestId('other-bill')
      expect(other).toHaveTextContent('2Lamb Kofta₹84')
      expect(other).toHaveTextContent('Total₹84')
      expect(screen.getByText('Another bill is still open on this table. Left to pay on it: ₹84.')).toBeInTheDocument()
      expect(screen.getByText('If you send a new order, it starts a new bill.')).toBeInTheDocument()
    })

    it('N3: says so when a colleague has opened an order, and opens it without losing the dishes', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      newOrder()
      const loadTableOrder = vi.fn().mockResolvedValue(undefined)
      useServeStore.setState({ loadTableOrder } as never)
      h.bills = [bill('OLD', 84, { invoice_printed: 1 }), bill('NEW', 9, { waiter: 'other' })]
      h.paid = { OLD: 0, NEW: 0 }
      render(<OrderPage />)
      expect(await screen.findByText(/Someone else has opened an order on this table/)).toBeInTheDocument()
      expect(screen.queryByText(/starts a new bill/)).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Open order' }))
      expect(loadTableOrder).toHaveBeenCalledWith('T1', { force: true, keepUnsent: 'failure' })
    })
  })
})

describe('S3: the check of the online payments never answers', () => {
  it('opens an own table at once, and says "not checked" after a limit', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    h.hang = true
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('You'))
    expect(await card()).toHaveTextContent('Checking online payments')
    await user.click(await card())
    expect(h.navigate).toHaveBeenCalledWith('/table/T1')
    await wait(10_000)
    expect(await card()).toHaveTextContent('Online payment not checked')
  })

  it('leaves the decision to the server while the orders are not known either', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    h.ordersHang = true
    render(<TablesPage />)
    await user.click(await card())
    expect(screen.queryByText('This table is taken.')).not.toBeInTheDocument()
    expect(h.navigate).toHaveBeenCalledWith('/table/T1')
  })
})

describe('S4: a merged pair', () => {
  it.each([
    ['this', 1, 0],
    ['the other', 0, 1],
  ])('takes the points used on %s bill off, and counts the pair once', async (_name, first, second) => {
    const pair = (name: string, other: string, points: number) =>
      bill(name, 100, { custom_merged_pos_invoice: other, custom_merged_total: 100, redeem_loyalty_points: points, loyalty_amount: points * 30 })
    h.bills = [pair('A', 'B', first), pair('B', 'A', second)]
    h.paid = { A: 50, B: 50 }
    render(<TablesPage />)
    await waitFor(async () => expect(await card()).toHaveTextContent('₹120left to pay'))
  })
})

describe('Order: print, totals and pictures', () => {
  it('prints without a warning: the paper says what was paid online, or that it was not checked', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    h.hang = true
    render(<OrderPage />)
    await user.click(await screen.findByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('button', { name: 'Print bill' }))
    await wait(12_000)
    expect(h.printOrder).toHaveBeenCalled()
    expect(h.warn).not.toHaveBeenCalled()
  })

  it('S6: uses the total the server gives with the payment, not the one read when the page opened', async () => {
    h.totals = { payable: 150, paid_online: 100 }
    render(<OrderPage />)
    await waitFor(() =>
      expect(screen.getByTestId('order-totals')).toHaveTextContent('Total₹150Paid online₹100Left to pay₹50')
    )
  })

  it('S8: shows the picture of the dish, and only text when it does not load', async () => {
    const { container } = render(<OrderPage />)
    await screen.findByText('Soup')
    const picture = container.querySelector('img')
    expect(picture).toHaveAttribute('src', '/files/soup.jpg')
    act(() => void picture!.dispatchEvent(new Event('error')))
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('Soup')).toBeInTheDocument()
  })
})
