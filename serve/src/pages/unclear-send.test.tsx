import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The page, its store and its hook are real. The server is a small copy of `sync_order`: a request_id it has
 * recorded returns the first result, a stale edit or a taken table is refused. The real function was run
 * against the same cases on a bench.
 */
type Item = { item: string; item_name: string; qty: number; rate: number; comment?: string; reservation_line_key?: string }
type Send = { request_id: string; table?: string; invoice?: string; last_modified_time?: string; items: Item[] }
const h = vi.hoisted(() => {
  const server = {
    orders: [] as Array<{ name: string; table?: string; items: Item[]; version: number }>,
    seen: new Map<string, string>(),
    sends: [] as Send[],
    /** What happens to the next sends: the answer is lost, the request is lost, or it is refused. */
    /** Answers that wait until the test gives them: the method, and what lets it go on. */
    held: new Map<string, Promise<void>>(),
    next: [] as Array<'no answer' | 'answer lost' | 'request lost' | 'running' | Record<string, unknown>>,
    mayView: true,
    isClosed: false,
  }
  return { server, params: { table: 'T1' as string | undefined }, path: '/table/T1', navigate: vi.fn(), success: vi.fn(), user: 'me' }
})
const { server } = h

function reply(order: (typeof server.orders)[number]) {
  return {
    name: order.name, customer: 'C1', customer_name: 'Ada', no_of_pax: 2, custom_comments: '', modified: `v${order.version}`,
    items: order.items.map((item, n) => ({ ...item, name: `${order.name}-${n}`, item_code: item.item, comment: item.comment ?? '' })),
  }
}
function syncOrder(send: Send) {
  server.sends.push(send)
  const fate = server.next.shift()
  if (fate === 'no answer') return new Promise<never>(() => undefined)
  if (fate === 'request lost') throw { httpStatus: 0, message: 'Network Error' }
  if (fate === 'running') throw { httpStatus: 417, message: 'Another update for this order is still in progress.' }
  if (fate && typeof fate === 'object') throw fate
  let order = server.orders.find((row) => row.name === server.seen.get(send.request_id))
  if (!order) {
    const open = send.table ? server.orders.find((row) => row.table === send.table) : undefined
    if (open && (send.invoice !== open.name || send.last_modified_time !== `v${open.version}`)) {
      return { message: { status: 'Failure' } }
    }
    order = open ?? { name: `INV-${server.orders.length + 1}`, table: send.table, items: [], version: 0 }
    if (!open) server.orders.push(order)
    order.items = send.items
    order.version += 1
    server.seen.set(send.request_id, order.name)
  }
  if (fate === 'answer lost') throw { httpStatus: 0, message: 'Network Error' }
  return { message: reply(order) }
}

/** Holds the answers to one method. The server has done its work by the time the answer is let go. */
function hold(method: string) {
  let release = () => {}
  server.held.set(method, new Promise<void>((resolve) => (release = resolve)))
  return async () => {
    server.held.delete(method)
    await act(async () => release())
  }
}

vi.mock('react-router-dom', () => ({
  useNavigate: () => h.navigate,
  useParams: () => h.params,
  useLocation: () => ({ pathname: h.path }),
}))
vi.mock('@ury/ui', async () => ({
  ...(await vi.importActual<typeof import('@ury/ui')>('@ury/ui')),
  showToast: { success: h.success, error: vi.fn(), warning: vi.fn() },
}))
vi.mock('@ury/core', async () => ({
  ...(await vi.importActual<typeof import('@ury/core')>('@ury/core')),
  formatCurrency: (n: number) => `₹${n}`,
  call: {
    post: vi.fn(async (method: string, args: Send) => {
      const name = method.split('.').pop()!
      await server.held.get(name)
      if (name === 'sync_order') return syncOrder(args)
      return { message: { source_invoice: 'INV-1', new_invoice: 'INV-2' } }
    }),
    get: vi.fn(async (method: string, args: { table?: string }) => {
      if (method.endsWith('.get_order_invoice')) {
        const order = server.orders.find((row) => row.table === args.table)
        await server.held.get(`order ${args.table}`)
        return { message: order ? reply(order) : null }
      }
      if (method.endsWith('.get_captain_context')) {
        if (server.isClosed) await server.held.get('context T1')
        return { message: { opening_state: { pos_open: !server.isClosed } } }
      }
      return { message: [] }
    }),
  },
  db: { getDocList: vi.fn().mockResolvedValue([]) },
}))
vi.mock('../lib/table-order-context-api', () => ({
  getTableOrderContext: vi.fn(async (table: string) => {
    await server.held.get(`context ${table}`)
    const order = server.orders.find((row) => row.table === table)
    return {
      table: { name: table, restaurant_room: null },
      order: order ? reply(order) : null,
      assignment: null,
      permissions: { view: server.mayView, modify: true, reduce_items: true, remove_items: true, transfer_table: true, transfer_captain: true },
    }
  }),
}))
vi.mock('../hooks/usePaidOnline', () => ({
  usePaidOnline: () => ({ totals: undefined, otherBills: [], check: vi.fn(async () => ({ paidOnline: 0 })), retry: vi.fn() }),
}))
vi.mock('../lib/cancel-api', () => ({ canCancelOrder: vi.fn().mockResolvedValue(false), cancelOrder: vi.fn() }))
vi.mock('../components/ServeMenu', () => ({ default: () => null }))
vi.mock('../components/AttachLoyaltyMember', () => ({ default: () => null }))
vi.mock('../operations', () => ({
  OperationalTools: (props: { extraItems: Array<{ key: string; label: string; onSelect: () => void }> }) =>
    props.extraItems.map((item) => <button key={item.key} onClick={item.onSelect}>{item.label}</button>),
}))
vi.mock('../hooks/useCaptainContext', () => {
  const value = {
    context: { user: 'me', pos_profile: { name: 'POS', remove_items: true } },
    capabilities: { canTakeTableOrders: true, canTakeawayOrder: true, canAccessOtherCaptainsTables: true, canTransferTable: true, canTransferCaptain: true },
    branch: 'Main', rooms: [{ name: 'Hall', branch: 'Main' }], isLoading: false, error: null, refetch: vi.fn(),
  }
  return { useCaptainContext: () => value }
})
vi.mock('../lib/captain-table-api', async (original) => ({
  ...(await original<object>()),
  getBranchCaptains: vi.fn().mockResolvedValue([{ name: 'cara', label: 'Cara' }]),
}))
vi.mock('../lib/table-api', async (original) => ({
  ...(await original<object>()),
  getVacantTablesForBranch: vi.fn().mockResolvedValue([{ name: 'T2', restaurant_room: 'Hall' }]),
  getRooms: vi.fn().mockResolvedValue([{ name: 'Hall', branch: 'Main' }]),
  getTables: vi.fn(async () =>
    ['T1', 'T2'].map((name) => ({ name, occupied: server.orders.some((order) => order.table === name) ? 1 : 0, latest_invoice_time: null, is_take_away: 0, restaurant_room: 'Hall', table_shape: 'Square' }))
  ),
}))

import en from '../i18n/locales/en.json'
import OrderPage from './Order'
import TablesPage from './Tables'
import { useServeStore } from '../store/serve-store'
import { useRootStore } from '../store/root-store'
import { endPendingSendsOfThisLogin, startPendingSendStorage } from '../lib/pending-send-storage'

const dish = (name: string, quantity: number) => ({
  id: name, item: name, item_name: name, name, price: 5, quantity, image: null, course: '',
})
const row = (name: string, qty: number, key = name) => ({ item: name, item_name: name, qty, rate: 5, reservation_line_key: key })
const store = () => useServeStore.getState()
const cart = () => store().activeOrders.map((line) => [line.name, line.quantity])
const button = (name: string | RegExp) => screen.findByRole('button', { name })
let user: ReturnType<typeof userEvent.setup>

/** Opens the table (or takeaway) and puts dishes in the cart. */
async function open(...dishes: Array<ReturnType<typeof dish>>) {
  const page = render(<OrderPage />)
  await button('Order')
  await act(async () => {
    for (const item of dishes) await store().addToOrder(item as never)
    store().setSelectedCustomer({ id: 'C1', name: 'Ada', phone: '' })
  })
  await user.click(await button('Order'))
  return page
}
const send = async () => user.click(await button(/^(Send to kitchen|Update order)$/))

/** Like the browser's: the saved names are its own keys. */
const memoryStorage = () => {
  const saved: Record<string, unknown> = {}
  const define = (name: string, value: unknown) => Object.defineProperty(saved, name, { value })
  define('getItem', (key: string) => saved[key] ?? null)
  define('setItem', (key: string, value: string) => void (saved[key] = value))
  define('removeItem', (key: string) => void delete saved[key])
  return saved
}
let stopStorage: () => void
const signIn = (name: string) => act(() => useRootStore.setState({ user: { name, roles: [] } }))
/** Forgets all that is in memory, as a browser reload does, and starts again. */
const reload = (name: string) => {
  stopStorage()
  useRootStore.setState({ user: null })
  store().discardDraft()
  useServeStore.setState({ submitting: false })
  stopStorage = startPendingSendStorage()
  signIn(name)
}
const minutes = (n: number) => act(async () => void (await vi.advanceTimersByTimeAsync(n * 60_000)))

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  Object.assign(server, { orders: [], seen: new Map(), sends: [], next: [], mayView: true, held: new Map(), isClosed: false })
  Object.assign(h, { params: { table: 'T1' }, path: '/table/T1' })
  h.navigate.mockReset()
  h.success.mockReset()
  vi.stubGlobal('localStorage', memoryStorage())
  useRootStore.setState({ user: { name: 'me', roles: [] } })
  store().discardDraft()
  stopStorage = startPendingSendStorage()
  useServeStore.setState({
    posProfile: { name: 'POS', branch: 'Main' },
    submitting: false,
    tablesNotice: null,
    menuItems: [dish('Soup', 1), dish('Tea', 1)],
    fetchMenuItems: vi.fn(),
  } as never)
})
afterEach(() => {
  stopStorage()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('an unclear send', () => {
  it('R1: is settled by the same request, not by a dish of a colleague that looks the same', async () => {
    await open(dish('Soup', 2))
    server.next = ['request lost']
    await send()
    const key = store().activeOrders[0].uniqueId!
    server.orders.push({ name: 'OTHER', table: 'T1', items: [row('Soup', 2, key)], version: 1 })
    await user.click(await button('Check again'))
    // Refused: the table is taken. The own soups are still there.
    expect(await screen.findByText(/The order was not sent/)).toBeInTheDocument()
    expect(cart()).toEqual([['Soup', 2]])
    expect(server.orders).toHaveLength(1)
  })

  it('R2: was saved after all, and is not made a second time, also when the till took a dish off', async () => {
    await open(dish('Soup', 2), dish('Tea', 1))
    server.next = ['answer lost']
    await send()
    expect(await screen.findByText('Sending, not confirmed')).toBeInTheDocument()
    expect(await button('Send to kitchen')).toBeDisabled()
    server.orders[0].items = [server.orders[0].items[0]]
    await user.click(await button('Check again'))
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/'))
    expect(server.sends[1]).toEqual(server.sends[0])
    expect(server.orders).toHaveLength(1)
    expect(server.orders[0].items).toHaveLength(1)
    expect(cart()).toEqual([])
    expect(h.success).toHaveBeenCalledWith(en.serve.order_sent)
  })

  it('stays unclear while the first one is still running', async () => {
    await open(dish('Soup', 2))
    server.next = ['request lost', 'running']
    await send()
    await user.click(await button('Check again'))
    expect(await screen.findByText('Another update for this order is still in progress.')).toBeInTheDocument()
    expect(await button('Check again')).toBeEnabled()
    expect(cart()).toEqual([['Soup', 2]])
  })

  it('survives Back, blocks other tables, and is settled after opening the table again', async () => {
    const page = await open(dish('Soup', 2))
    server.next = ['answer lost']
    await send()
    await button('Check again')
    page.unmount()

    const tables = render(<TablesPage />)
    await user.click(await button(/^T2,/))
    expect(await screen.findByText(/Open Table T1 first/)).toBeInTheDocument()
    tables.unmount()

    h.navigate.mockReset()
    render(<OrderPage />)
    await button('Check again')
    expect(cart()).toEqual([['Soup', 2]])
    await user.click(await button('Check again'))
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/'))
    expect(server.orders).toHaveLength(1)
  })

  it('after some minutes shows the saved order next to the dishes before it sends again', async () => {
    await open(dish('Soup', 2))
    server.next = ['answer lost']
    await send()
    await button('Check again')
    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)))
    await user.click(await button('Check again'))
    const saved = (await screen.findByText('On the saved order')).closest('section')!
    expect(within(saved).getByText('Soup')).toBeInTheDocument()
    expect(screen.getByText('Sending, not confirmed')).toBeInTheDocument()
    const titles = [...screen.getByTestId('order-items-scroll').querySelectorAll('h2')].map((title) => title.textContent)
    expect(titles).toEqual(['Sending, not confirmed', 'On the saved order'])
    expect(server.sends).toHaveLength(1)

    await user.click(await button('Send again'))
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/'))
    expect(server.sends[1]).toEqual(server.sends[0])
    expect(server.orders).toHaveLength(1)
  })

  it('for takeaway is checked at once, and later only left', async () => {
    Object.assign(h, { params: {}, path: '/takeaway' })
    await open(dish('Soup', 1))
    server.next = ['answer lost', 'request lost']
    await send()
    await user.click(await button('Check again'))
    await button('Check again')
    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)))
    expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
    await user.click(await button('Leave without sending'))
    expect(server.sends).toHaveLength(2)
    expect(server.orders).toHaveLength(1)
    expect(store().pendingSend).toBeNull()
  })
})

describe('a send that is never answered', () => {
  it('counts as unclear after 45 seconds, the first time and again', async () => {
    await open(dish('Soup', 2))
    server.next = ['no answer', 'no answer']
    await send()
    await minutes(0.7)
    expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
    await minutes(0.1)
    await user.click(await button('Check again'))
    await minutes(0.8)
    await user.click(await button('Check again'))
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/'))
    expect(new Set(server.sends.map((sent) => sent.request_id)).size).toBe(1)
    expect(server.orders).toHaveLength(1)
  })

  it('holds the other tables while it is running', async () => {
    const page = await open(dish('Soup', 2))
    server.next = ['no answer']
    await send()
    await waitFor(() => expect(server.sends).toHaveLength(1))
    page.unmount()
    render(<TablesPage />)
    await user.click(await button(/^T2,/))
    expect(await screen.findByText(/Open Table T1 first/)).toBeInTheDocument()
    expect(h.navigate).not.toHaveBeenCalled()
  })
})

describe('after a browser reload', () => {
  const unclearTakeaway = async () => {
    Object.assign(h, { params: {}, path: '/takeaway' })
    const page = await open(dish('Soup', 1))
    act(() => store().setSelectedCustomer({ id: 'C1', name: 'Ada', phone: '555-x' }))
    server.next = ['answer lost']
    await send()
    await button('Check again')
    page.unmount()
  }

  it('an unclear takeaway is shown on Tables and on its own page, and is not made twice', async () => {
    await unclearTakeaway()
    expect(JSON.stringify(localStorage)).not.toContain('555-x')
    reload('me')
    const tables = render(<TablesPage />)
    expect(await screen.findByText(/Takeaway: we could not confirm/)).toBeInTheDocument()
    await user.click(await button('Open Takeaway'))
    expect(h.navigate).toHaveBeenCalledWith('/takeaway')
    tables.unmount()
    h.navigate.mockReset()
    render(<OrderPage />)
    expect(cart()).toEqual([['Soup', 1]])
    await user.click(await button('Check again'))
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/'))
    expect(server.sends[1]).toEqual(server.sends[0])
    expect(server.orders).toHaveLength(1)
    reload('me')
    expect(store().pendingSend).toBeNull()
  })

  it('a send that was still running is kept too', async () => {
    const page = await open(dish('Soup', 2))
    server.next = ['no answer']
    await send()
    await waitFor(() => expect(server.sends).toHaveLength(1))
    page.unmount()
    reload('me')
    render(<OrderPage />)
    expect(await button('Check again')).toBeEnabled()
    expect(cart()).toEqual([['Soup', 2]])
  })

  it('is not shown to another user, and waits for its own', async () => {
    await unclearTakeaway()
    reload('other')
    expect(store().pendingSend).toBeNull()
    expect(cart()).toEqual([])
    signIn('me')
    expect(store().pendingSend).not.toBeNull()
    // Also without a reload in between.
    signIn('other')
    expect(store().pendingSend).toBeNull()
    expect(cart()).toEqual([])
  })

  it('is not repeated after a new login of the same person', async () => {
    await unclearTakeaway()
    reload('nobody')
    act(() => endPendingSendsOfThisLogin())
    signIn('me')
    render(<OrderPage />)
    expect(await button('Leave without sending')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
  })

  it('leaves the cart alone when another page is opened by its address', async () => {
    await unclearTakeaway()
    reload('me')
    Object.assign(h, { params: { table: 'T2' }, path: '/table/T2' })
    render(<OrderPage />)
    expect(await screen.findByText(/Open Takeaway first/)).toBeInTheDocument()
    expect(cart()).toEqual([['Soup', 1]])
  })
})

it('sign-out warns about unsent dishes, and removes them and the unclear send', async () => {
  const page = await open(dish('Soup', 2))
  server.next = ['answer lost']
  await send()
  await button('Check again')
  page.unmount()
  render(<TablesPage />)
  const logoutUser = vi.fn().mockResolvedValue(undefined)
  act(() => useRootStore.setState({ logoutUser }))
  await user.click(await button('Log out'))
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent('Table T1 has changes that were not sent or not confirmed. They are removed.')
  await user.click(within(dialog).getByRole('button', { name: 'Log out' }))
  await waitFor(() => expect(logoutUser).toHaveBeenCalled())
  expect(store().pendingSend).toBeNull()
  expect(cart()).toEqual([])
  expect(Object.keys(localStorage).filter((key) => key.includes('pending_send'))).toEqual([])
})

it('an answer that comes after a sign-out leaves the next cart alone', async () => {
  await open(dish('Soup', 2))
  server.next = ['no answer']
  await send()
  await waitFor(() => expect(server.sends).toHaveLength(1))
  act(() => store().discardDraft())
  signIn('other')
  await minutes(0.8)
  expect(store().pendingSend).toBeNull()
})

it('a reload of the order settles an older unclear send', async () => {
  await open(dish('Soup', 2))
  server.next = ['answer lost']
  await send()
  await button('Check again')
  await minutes(5)
  await user.click(await button('Check again'))
  await user.click(await button('Reload order'))
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Reload order' }))
  await waitFor(() => expect(store().pendingSend).toBeNull())
  expect(cart()).toEqual([['Soup', 2]])
  expect(store().hasUnsentDraft()).toBe(false)
})

describe('a refused send', () => {
  const refused = { httpStatus: 403, message: 'You are not allowed to change this order.' }

  it('R3: does not hold the captain, also when the table may no longer be opened', async () => {
    const page = await open(dish('Soup', 2))
    server.next = [refused]
    await send()
    expect(await screen.findByText(refused.message)).toBeInTheDocument()
    expect(cart()).toEqual([['Soup', 2]])
    expect(store().pendingSend).toBeNull()
    server.mayView = false
    page.unmount()

    render(<TablesPage />)
    await user.click(await button(/^T2,/))
    await user.click(await button('Discard and open'))
    expect(h.navigate).toHaveBeenLastCalledWith('/table/T2')
  })

  it('can be sent again with a new id', async () => {
    await open(dish('Soup', 2))
    server.next = [refused]
    await send()
    await screen.findByText(refused.message)
    await send()
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/'))
    expect(server.sends[1].request_id).not.toBe(server.sends[0].request_id)
    expect(server.orders).toHaveLength(1)
  })

  it('R5: names everything a reload takes away, before and after', async () => {
    server.orders.push({ name: 'INV-1', table: 'T1', items: [row('Soup', 2), row('Tea', 1), row('Rice', 3)], version: 1 })
    render(<OrderPage />)
    await button('Update order')
    await act(async () => {
      await store().updateQuantity('Soup', 5)
      await store().removeFromOrder('Tea')
      await store().updateQuantity('Rice', 1)
      store().updateItemComment('Soup', 'no salt')
      store().setSelectedCustomer({ id: 'C2', name: 'Bo', phone: '' })
      store().setNoOfPax(4)
      store().setOrderComment('window')
    })
    server.orders[0].version = 2
    await send()
    await user.click(await button('Reload order'))
    const dialog = await screen.findByRole('dialog')
    const changes =
      '3 × Soup (new), Soup, note “no salt”, 2 × Rice (taken off), 1 × Tea (taken off), customer Bo, guests 4, order note “window”.'
    expect(dialog).toHaveTextContent(changes)
    expect(cart()).toEqual([['Soup', 5], ['Rice', 1]])
    await user.click(within(dialog).getByRole('button', { name: 'Reload order' }))
    expect(await screen.findByText(`Order reloaded. Removed from your screen: ${changes}`)).toBeInTheDocument()
    expect(cart()).toEqual([['Soup', 2], ['Tea', 1], ['Rice', 3]])
    expect(store().hasUnsentDraft()).toBe(false)
  })
})

describe('a refusal that comes after the captain has left', () => {
  const reason = 'Table T1 is reserved for 8:00 PM.'
  const refused = { httpStatus: 417, message: reason }
  const full = [['Soup', 2, 'ALLERGY: nuts']]
  const fullCart = () => store().activeOrders.map((line) => [line.name, line.quantity, line.comment])
  const go = (path: string) => Object.assign(h, { path, params: path.startsWith('/table/') ? { table: path.slice(7) } : {} })

  /** Sends T1 with notes and 9 guests, and leaves before the answer. */
  async function sendAndLeave() {
    const page = await open(dish('Soup', 2))
    act(() => {
      store().updateItemComment(store().activeOrders[0].uniqueId!, 'ALLERGY: nuts')
      store().setOrderComment('window seat')
      store().setNoOfPax(9)
    })
    const answer = hold('sync_order')
    server.next = [refused]
    await send()
    await waitFor(() => expect(store().pendingSend).not.toBeNull())
    page.unmount()
    return answer
  }
  const expectAllBack = () => {
    expect(fullCart()).toEqual(full)
    expect(store()).toMatchObject({ orderComment: 'window seat', noOfPax: 9, selectedCustomer: { id: 'C1' } })
  }

  it('is told on Tables with the table and the reason, and the order opens as it was sent', async () => {
    const answer = await sendAndLeave()
    const tables = render(<TablesPage />)
    await user.click(await button(/^T2,/))
    await screen.findByText(/Open Table T1 first/)
    await answer()
    expect(await screen.findByText('Table T1: the order was not saved.')).toBeInTheDocument()
    expect(screen.getByText(reason)).toBeInTheDocument()
    expect(screen.queryByText(/Open Table T1 first/)).not.toBeInTheDocument()
    await user.click(await button('Open Table T1'))
    expect(h.navigate).toHaveBeenLastCalledWith('/table/T1')
    tables.unmount()

    render(<OrderPage />)
    expect(await screen.findByText(reason)).toBeInTheDocument()
    expectAllBack()
    await user.click(await button('Order'))
    await send()
    await waitFor(() => expect(server.orders).toHaveLength(1))
    expect(server.sends[1]).toMatchObject({ table: 'T1', comments: 'window seat', no_of_pax: 9, items: [{ qty: 2, comment: 'ALLERGY: nuts' }] })
    expect(store().refusedSend).toBeNull()
  })

  it('does not lose the dishes to another table, tapped or opened by its address', async () => {
    const answer = await sendAndLeave()
    go('/table/T2')
    const other = render(<OrderPage />)
    await answer()
    expect(await screen.findByText('Table T1: the order was not saved.')).toBeInTheDocument()
    expectAllBack()
    other.unmount()

    render(<TablesPage />)
    await user.click(await button(/^T2,/))
    expect(await screen.findByRole('dialog')).toHaveTextContent('Table T1 has changes you did not send')
    expectAllBack()
  })

  it('keeps notes and guests when the table is opened again before the answer', async () => {
    const answer = await sendAndLeave()
    render(<OrderPage />)
    await button('Order')
    await answer()
    expect(await screen.findByText(reason)).toBeInTheDocument()
    expectAllBack()
  })

  it('is kept over a browser reload, and only for the captain who sent it', async () => {
    await (await sendAndLeave())()
    await waitFor(() => expect(store().refusedSend).not.toBeNull())
    reload('other')
    expect(store().refusedSend).toBeNull()
    expect(cart()).toEqual([])
    reload('me')
    render(<TablesPage />)
    expect(await screen.findByText(reason)).toBeInTheDocument()
    expectAllBack()
  })

  it('can be discarded on Tables, after a question', async () => {
    await (await sendAndLeave())()
    render(<TablesPage />)
    await user.click(await button('Discard the changes'))
    const dialog = await screen.findByRole('dialog')
    expectAllBack()
    await user.click(within(dialog).getByRole('button', { name: 'Discard the changes' }))
    expect(cart()).toEqual([])
    expect(screen.queryByText(reason)).not.toBeInTheDocument()
  })

  it('also when the check before the send stops it', async () => {
    const page = await open(dish('Soup', 2))
    server.isClosed = true
    const answer = hold('context T1')
    await send()
    page.unmount()
    render(<TablesPage />)
    await user.click(await button(/^T2,/))
    expect(await screen.findByText(/Open Table T1 first/)).toBeInTheDocument()
    await answer()
    expect(await screen.findByText('Table T1: the order was not saved.')).toBeInTheDocument()
    expect(screen.getByText(en.serve.pos_closed)).toBeInTheDocument()
    expect(cart()).toEqual([['Soup', 2]])
    expect(server.sends).toHaveLength(0)
  })
})

describe('an answer that comes when another page is open', () => {
  const saved = () => server.orders.push({ name: 'INV-1', table: 'T1', items: [row('Rice', 3)], version: 1 })
  const takeaway = async () => {
    Object.assign(h, { params: {}, path: '/takeaway' })
    return open(dish('Soup', 1))
  }

  it('does not put the order of a table in a takeaway', async () => {
    saved()
    const answer = hold('order T1')
    const page = render(<OrderPage />)
    await waitFor(() => expect(store().orderLoading).toBe(true))
    page.unmount()
    await takeaway()
    await answer()
    expect(cart()).toEqual([['Soup', 1]])
    await send()
    await waitFor(() => expect(server.sends).toHaveLength(1))
    expect(server.sends[0].invoice).toBeNull()
  })

  it('does not reload a table that was left', async () => {
    saved()
    const page = render(<OrderPage />)
    await button('Update order')
    await act(() => store().updateQuantity('Rice', 4))
    server.orders[0].version = 2
    await send()
    const answer = hold('context T1')
    await user.click(await button('Reload order'))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Reload order' }))
    page.unmount()
    act(() => store().discardDraft())
    await takeaway()
    await answer()
    expect(cart()).toEqual([['Soup', 1]])
  })

  it('does not clear the next cart when a split ends late', async () => {
    server.orders.push({ name: 'INV-1', table: 'T1', items: [row('Rice', 3), row('Tea', 1)], version: 1 })
    const page = render(<OrderPage />)
    await button('Update order')
    const answer = hold('split_bill')
    await split()
    page.unmount()
    await takeaway()
    h.navigate.mockReset()
    await answer()
    await waitFor(() => expect(h.success).toHaveBeenCalled())
    expect(cart()).toEqual([['Soup', 1]])
    expect(h.navigate).not.toHaveBeenCalled()
  })
})

async function split() {
  await user.click(await button('More'))
  await user.click(await button('Split bill'))
  const dialog = await screen.findByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: 'One more, Rice' }))
  await user.click(within(dialog).getByRole('button', { name: 'Split bill' }))
}

describe('a split or a move without an answer', () => {
  const start = async () => {
    server.orders.push({ name: 'INV-1', table: 'T1', items: [row('Rice', 3), row('Tea', 1)], version: 1 })
    render(<OrderPage />)
    await button('Update order')
  }
  const pick = async (menu: string, option: RegExp, confirm: string) => {
    await user.click(await button('More'))
    await user.click(await button(menu))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('button', { name: option }))
    await user.click(within(dialog).getByRole('button', { name: confirm }))
  }
  const cases: Array<[string, string, () => Promise<void>, RegExp]> = [
    ['split', 'split_bill', () => split(), /may not have been split. Check the bills of Table T1/],
    ['table move', 'table_transfer', () => pick(en.serve.transfer_table, /T2/, en.serve.move), /may not have been moved. Check tables T1 and T2/],
    ['hand-over', 'captain_transfer', () => pick(en.serve.transfer_captain, /Cara/, en.serve.give), /Check who has Table T1/],
  ]
  it.each(cases)('%s ends after 45 seconds, closes and says what to check', async (_name, method, run, text) => {
    await start()
    hold(method)
    await run()
    await minutes(0.7)
    expect(store().tablesNotice).toBeNull()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await minutes(0.1)
    expect(store().tablesNotice).toMatch(text)
    expect(h.navigate).toHaveBeenCalledWith('/')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(store().submitting).toBe(false)
    render(<TablesPage />)
    expect(await screen.findByText(text)).toBeInTheDocument()
  })
})

describe('what is kept on the tablet', () => {
  const entries = () => Object.keys(localStorage).filter((key) => key.includes('pending_send'))
  const unclear = async () => {
    const page = await open(dish('Soup', 2))
    act(() => {
      store().setSelectedCustomer({ id: 'C1', name: 'Ada Lovelace', phone: '555-x' })
      store().setOrderComment('window seat')
    })
    server.next = ['request lost']
    await send()
    await button('Check again')
    page.unmount()
  }

  it('has no name or phone, and the note only in the request', async () => {
    await unclear()
    const kept = JSON.stringify(localStorage)
    expect(kept).not.toMatch(/Ada|555-x/)
    expect(kept.match(/window seat/g)).toHaveLength(1)
    reload('me')
    expect(store()).toMatchObject({ orderComment: 'window seat', selectedCustomer: { id: 'C1', name: 'C1', phone: '' } })
    render(<OrderPage />)
    await user.click(await button('Check again'))
    await waitFor(() => expect(server.orders).toHaveLength(1))
    expect(server.sends[1]).toEqual(server.sends[0])
  })

  it('goes after 12 hours, for every user, with the page open or at the next start', async () => {
    await unclear()
    reload('other')
    await minutes(11 * 60 + 55)
    expect(entries()).toHaveLength(1)
    await minutes(10)
    expect(entries()).toEqual([])

    signIn('me')
    await unclear()
    stopStorage()
    await minutes(12 * 60 + 5)
    expect(entries()).toHaveLength(1)
    // Nobody has to sign in for it.
    useRootStore.setState({ user: null })
    stopStorage = startPendingSendStorage()
    expect(entries()).toEqual([])
  })
})

describe('dishes that were typed and not sent', () => {
  const go = (path: string) => Object.assign(h, { path, params: path.startsWith('/table/') ? { table: path.slice(7) } : {} })
  const entries = () => Object.keys(localStorage).filter((key) => key.includes('pending_send'))
  const typeAndLeave = async () => {
    const page = await open(dish('Soup', 2))
    act(() => {
      store().setSelectedCustomer({ id: 'C1', name: 'Ada Lovelace', phone: '555-x' })
      store().updateItemComment(store().activeOrders[0].uniqueId!, 'ALLERGY: nuts')
      store().setOrderComment('window seat')
      store().setNoOfPax(9)
    })
    page.unmount()
  }
  const expectAllBack = () => {
    expect(store().activeOrders.map((line) => [line.name, line.quantity, line.comment])).toEqual([['Soup', 2, 'ALLERGY: nuts']])
    expect(store()).toMatchObject({ orderComment: 'window seat', noOfPax: 9, selectedCustomer: { id: 'C1' }, draftTable: 'T1' })
  }

  it.each(['/table/T2', '/takeaway', '/delivery'])('are held when %s opens by Back or by its address', async (path) => {
    server.orders.push({ name: 'INV-2', table: 'T2', items: [row('Rice', 3)], version: 1 })
    await typeAndLeave()
    go(path)
    render(<OrderPage />)
    expect(await screen.findByText('Table T1 has unsent changes.')).toBeInTheDocument()
    expectAllBack()
    await user.click(await button('Open Table T1'))
    expect(h.navigate).toHaveBeenLastCalledWith('/table/T1')
  })

  it('are removed on the other page only after a question', async () => {
    server.orders.push({ name: 'INV-2', table: 'T2', items: [row('Rice', 3)], version: 1 })
    await typeAndLeave()
    go('/table/T2')
    render(<OrderPage />)
    await user.click(await button('Discard the changes'))
    expectAllBack()
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard the changes' }))
    await button('Update order')
    expect(cart()).toEqual([['Rice', 3]])
    expect(entries()).toEqual([])
  })

  it('are shown on Tables, on the card too, never as sent', async () => {
    await typeAndLeave()
    render(<TablesPage />)
    expect(await screen.findByText('Table T1 has unsent changes.')).toBeInTheDocument()
    expect(screen.getByText(en.serve.unsent_help)).toBeInTheDocument()
    expect(await button('T1, Free, Not sent')).toBeInTheDocument()
    expect(await button('T2, Free')).toBeInTheDocument()
    expect(server.sends).toHaveLength(0)
    await user.click(await button('Discard the changes'))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard the changes' }))
    expect(screen.queryByText('Table T1 has unsent changes.')).not.toBeInTheDocument()
    expect(cart()).toEqual([])
  })

  it('come back after a browser reload, for the same user only, without a name or phone', async () => {
    await typeAndLeave()
    expect(JSON.stringify(localStorage)).not.toMatch(/Ada|555-x/)
    reload('other')
    expect(cart()).toEqual([])
    expect(store().getDraftDestination()).toBeNull()
    reload('me')
    expectAllBack()
    render(<OrderPage />)
    await user.click(await button('Order'))
    await send()
    await waitFor(() => expect(server.orders).toHaveLength(1))
    expect(server.sends[0]).toMatchObject({ table: 'T1', invoice: null, comments: 'window seat', no_of_pax: 9, customer: 'C1' })
    expect(entries()).toEqual([])
  })

  it('go 12 hours after the last change', async () => {
    await typeAndLeave()
    await minutes(11 * 60)
    expect(entries()).toHaveLength(1)
    act(() => store().setNoOfPax(3))
    await minutes(11 * 60)
    expect(entries()).toHaveLength(1)
    await minutes(65)
    expect(entries()).toEqual([])
  })

  it('keep a removed dish and a removed note on an order that was sent before', async () => {
    server.orders.push({ name: 'INV-1', table: 'T1', items: [row('Soup', 2), row('Tea', 1)], version: 1 })
    const page = render(<OrderPage />)
    await button('Update order')
    await act(() => store().removeFromOrder('Tea'))
    page.unmount()
    reload('me')
    expect(store().hasUnsentDraft()).toBe(true)
    render(<OrderPage />)
    expect(await screen.findByText(en.serve.to_remove)).toBeInTheDocument()
    expect(screen.queryByText(en.serve.outdated_title)).not.toBeInTheDocument()
    // The name is read again with the order.
    await waitFor(() => expect(store().selectedCustomer?.name).toBe('Ada'))
  })

  it.each([
    ['a new order', () => {}],
    ['an order that was open', () => server.orders.push({ name: 'INV-1', table: 'T1', items: [row('Tea', 1)], version: 1 })],
  ])('on %s: a change by a colleague is told, and nothing is mixed', async (_name, before) => {
    before()
    const page = render(<OrderPage />)
    await button(/^(Send to kitchen|View order|Update order)$/)
    await act(() => store().addToOrder(dish('Soup', 2) as never))
    act(() => store().setSelectedCustomer({ id: 'C1', name: 'Ada', phone: '' }))
    page.unmount()
    server.orders = [{ name: 'INV-1', table: 'T1', items: [row('Rice', 3)], version: 2 }]
    render(<OrderPage />)
    expect(await screen.findByText(en.serve.outdated_title)).toBeInTheDocument()
    await user.click(await button('Order'))
    await send()
    expect(await screen.findByText(/The order was not sent/)).toBeInTheDocument()
    expect(server.orders[0].items.map((item) => item.item)).toEqual(['Rice'])
    expect(cart()).toContainEqual(['Soup', 2])
  })

  it.each([
    ['Move to another table', en.serve.move_update_first],
    ['Give to another captain', en.serve.hand_over_update_first],
  ])('are not left behind by "%s"', async (action, message) => {
    server.orders.push({ name: 'INV-1', table: 'T1', items: [row('Soup', 2)], version: 1 })
    const page = render(<OrderPage />)
    await button('Order')
    await user.click(await button('Order'))
    const choose = async () => {
      await user.click(await button('More'))
      await user.click(await button(action))
    }
    // Without changes the order can be moved.
    await choose()
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await act(() => store().addToOrder(dish('Tea', 1) as never))
    await choose()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(cart()).toEqual([['Soup', 2], ['Tea', 1]])
    const notice = (await screen.findByText(message)).closest('[role]') as HTMLElement
    await user.click(within(notice).getByRole('button', { name: 'Update order' }))
    await waitFor(() => expect(server.orders[0].items.map((item) => item.item)).toEqual(['Soup', 'Tea']))
    expect(server.sends).toHaveLength(1)
    page.unmount()
  })

  it.each([
    ['Move to another table', en.serve.move_update_first],
    ['Give to another captain', en.serve.hand_over_update_first],
  ])('are not left behind by "%s" on Tables', async (action, message) => {
    server.orders.push({ name: 'INV-1', table: 'T1', items: [row('Soup', 2)], version: 1 })
    const page = await open(dish('Tea', 1))
    page.unmount()
    render(<TablesPage />)
    await button(/^T1, .*Not sent/)
    await user.click((await screen.findAllByRole('button', { name: en.serve.table_actions }))[0])
    await user.click(await screen.findByText(action))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(message)
    await user.click(within(dialog).getByRole('button', { name: 'Open Table T1' }))
    expect(h.navigate).toHaveBeenLastCalledWith('/table/T1')
    expect(cart()).toEqual([['Soup', 2], ['Tea', 1]])
  })

  it.each([
    ['T1', '/table/T1', 'Table T1'],
    ['takeaway', '/takeaway', 'Takeaway'],
    ['delivery', '/delivery', 'Delivery'],
  ])('keep a note without dishes on %s, also over a reload', async (destination, path, label) => {
    go(path)
    const page = render(<OrderPage />)
    await user.click(await button('Order'))
    act(() => store().setOrderComment('birthday'))
    page.unmount()
    reload('me')
    expect(store().getDraftDestination()).toBe(destination)
    go('/table/T2')
    const other = render(<OrderPage />)
    expect(await screen.findByText(`${label} has unsent changes.`)).toBeInTheDocument()
    other.unmount()
    go(path)
    render(<OrderPage />)
    await user.click(await button('Order'))
    expect(await screen.findByText('birthday')).toBeInTheDocument()
    act(() => store().setOrderComment(''))
    expect(store().getDraftDestination()).toBeNull()
    expect(entries()).toEqual([])
  })

  it('added after a refusal are kept over a reload too', async () => {
    const page = await open(dish('Soup', 2))
    server.next = [{ httpStatus: 417, message: 'Closed.' }]
    await send()
    await screen.findByText('Closed.')
    await act(() => store().addToOrder(dish('Tea', 1) as never))
    act(() => store().setOrderComment('later note'))
    page.unmount()
    reload('me')
    expect(cart()).toEqual([['Soup', 2], ['Tea', 1]])
    expect(store()).toMatchObject({ orderComment: 'later note', refusedSend: { detail: 'Closed.' } })
  })
})
