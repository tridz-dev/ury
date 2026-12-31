import { render, screen, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DINE_IN, TAKEAWAY } from '../data/order-types'
import { TAKEAWAY_DRAFT_KEY, useServeStore } from '../store/serve-store'

const navigate = vi.fn()
const refetch = vi.fn()
const {
  getRooms,
  getTables,
  getActiveTableOrders,
  getUserFullNames,
  mergeTablesBatch,
  unmergeTables,
  getVacantTablesForBranch,
  tableTransfer,
  captainTransfer,
  getBranchCaptains,
  showToastError,
  showToastSuccess,
  getServerTime,
  subscribeTableOccupancy,
} = vi.hoisted(() => ({
  getRooms: vi.fn(),
  getTables: vi.fn(),
  getActiveTableOrders: vi.fn(),
  getUserFullNames: vi.fn(),
  mergeTablesBatch: vi.fn(),
  unmergeTables: vi.fn(),
  getVacantTablesForBranch: vi.fn(),
  tableTransfer: vi.fn(),
  captainTransfer: vi.fn(),
  getBranchCaptains: vi.fn(),
  showToastError: vi.fn(),
  showToastSuccess: vi.fn(),
  getServerTime: vi.fn(),
  subscribeTableOccupancy: vi.fn(),
}))

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigate,
}))

vi.mock('@ury/ui', async () => {
  const actual = await vi.importActual<typeof import('@ury/ui')>('@ury/ui')
  return {
    ...actual,
    showToast: {
      success: showToastSuccess,
      error: showToastError,
    },
    Spinner: ({ message }: { message?: string }) => <div>{message ?? 'Loading'}</div>,
    MultiSelectTableDialog: ({
      open,
      onConfirm,
      sourceName,
    }: {
      open: boolean
      onConfirm: (names: string[]) => Promise<void>
      sourceName: string
    }) =>
      open ? (
        <div role="dialog" aria-label="merge-tables">
          <button type="button" onClick={() => void onConfirm(['T2'])}>
            Confirm merge {sourceName}
          </button>
        </div>
      ) : null,
  }
})

vi.mock('@ury/core', async () => {
  const actual = await vi.importActual<typeof import('@ury/core')>('@ury/core')
  return {
    ...actual,
    formatCurrency: (n: number) => `₹${n}`,
    subscribeTableOccupancy: (...args: unknown[]) => subscribeTableOccupancy(...args),
    call: {
      get: (...args: unknown[]) => getServerTime(...args),
    },
  }
})

vi.mock('../hooks/useCaptainContext', () => ({
  useCaptainContext: vi.fn(),
}))

vi.mock('../lib/table-api', async () => {
  const actual = await vi.importActual<typeof import('../lib/table-api')>('../lib/table-api')
  return {
    ...actual,
    getRooms: (...args: unknown[]) => getRooms(...args),
    getTables: (...args: unknown[]) => getTables(...args),
    mergeTablesBatch: (...args: unknown[]) => mergeTablesBatch(...args),
    unmergeTables: (...args: unknown[]) => unmergeTables(...args),
    getVacantTablesForBranch: (...args: unknown[]) => getVacantTablesForBranch(...args),
  }
})

vi.mock('../lib/order-api', () => ({
  tableTransfer: (...args: unknown[]) => tableTransfer(...args),
  captainTransfer: (...args: unknown[]) => captainTransfer(...args),
}))

vi.mock('../lib/captain-table-api', async () => ({
  ...(await vi.importActual<typeof import('../lib/captain-table-api')>('../lib/captain-table-api')),
  getActiveTableOrders: (...args: unknown[]) => getActiveTableOrders(...args),
  getUserFullNames: (...args: unknown[]) => getUserFullNames(...args),
  getBranchCaptains: (...args: unknown[]) => getBranchCaptains(...args),
}))

// Answers with the `paidOnline` of the orders each test sets up.
vi.mock('../lib/prepaid-api', () => ({
  CHECK_LIMIT_MS: 10_000,
  getOpenBillsPaidOnline: async () => {
    const orders: Map<string, { invoiceName: string; paidOnline: number }> =
      (await getActiveTableOrders.getMockImplementation()?.()) ?? new Map()
    return new Map([...orders.values()].map((order) => [order.invoiceName, order.paidOnline]))
  },
}))

vi.mock('../operations', () => ({
  OperationalTools: ({ extraItems = [] }: { extraItems?: Array<{ key: string; label: string; onSelect: () => void }> }) =>
    extraItems.map((item) => (
      <button key={item.key} type="button" onClick={item.onSelect}>
        {item.label}
      </button>
    )),
}))

import TablesPage from './Tables'
import { useCaptainContext } from '../hooks/useCaptainContext'

const mockedUseCaptainContext = vi.mocked(useCaptainContext)

beforeEach(() => {
  subscribeTableOccupancy.mockReturnValue(vi.fn())
})

type StubOpts = {
  rooms?: Array<{ name: string | null; branch: string }>
  multipleCashier?: boolean
  canAccessOther?: boolean
  canSettlePayment?: boolean
  canTakeawayOrder?: boolean
  canTransferCaptain?: boolean
  canTransferTable?: boolean
  contextError?: string | null
}

function stubContext(opts: StubOpts = {}) {
  const rooms = opts.rooms ?? [{ name: 'Hall A', branch: 'Main' }]
  const multipleCashier = opts.multipleCashier ?? true

  mockedUseCaptainContext.mockReturnValue({
    context: {
      user: 'captain1',
      roles: ['URY Captain'],
      branch: 'Main',
      rooms,
      pos_profile: {
        name: 'POS-Main',
        transfer_role_permissions: false,
        role_allowed_for_billing: false,
        role_restricted_for_table_order: false,
        serve_takeaway_allowed: false,
        remove_items: false,
        show_image: false,
        custom_enable_kot_reprint: false,
        custom_enable_multiple_cashier: multipleCashier,
      },
      role_restricted_for_table_order: false,
      opening_state: { pos_open: true },
    },
    user: { name: 'captain1', roles: ['URY Captain'] },
    roles: ['URY Captain'],
    branch: 'Main',
    rooms: rooms as never,
    posProfile: null,
    capabilities: {
      canTakeTableOrders: true,
      canAccessOtherCaptainsTables: opts.canAccessOther ?? false,
      canSettlePayment: opts.canSettlePayment ?? false,
      canTakeawayOrder: opts.canTakeawayOrder ?? false,
      canApplyDiscount: false,
      canCancelOrder: false,
      canTransferCaptain: opts.canTransferCaptain ?? false,
      canTransferTable: opts.canTransferTable ?? false,
      canPrintBill: true,
      canReprintKot: false,
    },
    openingState: { pos_open: true },
    isLoading: false,
    error: opts.contextError ?? null,
    refetch,
  } as never)
}

async function seedTableDraft() {
  useServeStore.setState({
    selectedTable: 'T1',
    selectedRoom: 'Hall A',
    selectedOrderType: DINE_IN,
    draftTable: 'T1',
    pendingSend: null,
  })
  await useServeStore.getState().addToOrder({
    id: 'ITEM-1',
    item: 'ITEM-1',
    item_name: 'Soup',
    name: 'Soup',
    price: 5,
    quantity: 1,
    image: null,
    course: '',
  })
}

async function seedTakeawayDraft() {
  useServeStore.getState().startTakeaway()
  await useServeStore.getState().addToOrder({
    id: 'ITEM-TW',
    item: 'ITEM-TW',
    item_name: 'Wrap',
    name: 'Wrap',
    price: 9,
    quantity: 1,
    image: null,
    course: '',
  })
}

describe('TablesPage room selection + ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useServeStore.getState().discardDraft()
    useServeStore.setState({
      selectedTable: null,
      selectedRoom: null,
      lastBrowsedRoom: null,
      draftTable: null,
      activeOrders: [],
      pendingSend: null,
      selectedOrderType: TAKEAWAY,
      posProfile: null,
    })
    getRooms.mockResolvedValue([
      { name: 'Hall A', branch: 'Main' },
      { name: 'Hall B', branch: 'Main' },
    ])
    getTables.mockResolvedValue([
      {
        name: 'T1',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
      {
        name: 'T2',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
    ])
    getActiveTableOrders.mockResolvedValue(new Map())
    getUserFullNames.mockResolvedValue(new Map())
  })

  it('multi-cashier shows only assigned rooms (not all branch rooms)', async () => {
    stubContext({
      rooms: [{ name: 'Hall A', branch: 'Main' }],
      multipleCashier: true,
    })

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Hall A' })).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: 'Hall B' })).not.toBeInTheDocument()
  })

  it('multi-cashier null assignment shows all branch rooms', async () => {
    stubContext({
      rooms: [{ name: null, branch: 'Main' }],
      multipleCashier: true,
    })

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Hall A' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Hall B' })).toBeInTheDocument()
    })
  })

  it('single-cashier shows all branch rooms regardless of assignment', async () => {
    stubContext({
      rooms: [{ name: 'Hall A', branch: 'Main' }],
      multipleCashier: false,
    })

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Hall A' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Hall B' })).toBeInTheDocument()
    })
  })

  it('retry on rooms failure reloads getRooms (not only context refetch)', async () => {
    const user = userEvent.setup()
    getRooms.mockRejectedValueOnce(new Error('rooms down')).mockResolvedValueOnce([
      { name: 'Hall A', branch: 'Main' },
    ])
    stubContext()

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByText('Tables did not load')).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => {
      expect(getRooms).toHaveBeenCalledTimes(2)
    })
    expect(refetch).not.toHaveBeenCalled()
  })

  it('ignores stale table responses after room change', async () => {
    const user = userEvent.setup()
    let resolveHallA: (value: unknown) => void = () => undefined
    const hallAPromise = new Promise((resolve) => {
      resolveHallA = resolve
    })

    stubContext({
      rooms: [
        { name: 'Hall A', branch: 'Main' },
        { name: 'Hall B', branch: 'Main' },
      ],
      multipleCashier: true,
    })
    getRooms.mockResolvedValue([
      { name: 'Hall A', branch: 'Main' },
      { name: 'Hall B', branch: 'Main' },
    ])

    getTables.mockImplementation((room: string) => {
      if (room === 'Hall A') {
        return hallAPromise.then(() => [
          {
            name: 'STALE-A',
            occupied: 0,
            latest_invoice_time: null,
            is_take_away: 0,
            restaurant_room: 'Hall A',
            table_shape: 'Square',
          },
        ])
      }
      return Promise.resolve([
        {
          name: 'FRESH-B',
          occupied: 0,
          latest_invoice_time: null,
          is_take_away: 0,
          restaurant_room: 'Hall B',
          table_shape: 'Square',
        },
      ])
    })

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Hall B' })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Hall B' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /FRESH-B/i })).toBeInTheDocument()
    })

    resolveHallA([])

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /FRESH-B/i })).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: /STALE-A/i })).not.toBeInTheDocument()
  })

  it('blocks other-captain tables unless backend capability allows access', async () => {
    const user = userEvent.setup()
    stubContext({ canAccessOther: false })
    getTables.mockResolvedValue([
      {
        name: 'T9',
        occupied: 1,
        latest_invoice_time: '2026-09-08 10:00:00',
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
    ])
    getActiveTableOrders.mockResolvedValue(
      new Map([
        [
          'T9',
          {
            invoiceName: 'INV-1',
            waiter: 'other-captain',
            payable: 100,
          paidOnline: 0,
            invoicePrinted: false,
          },
        ],
      ])
    )
    getUserFullNames.mockResolvedValue(new Map([['other-captain', 'Other Captain']]))

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T9/i })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: /T9/i }))

    expect(navigate).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('This table is with Other Captain.')
    expect(showToastError).not.toHaveBeenCalled()
  })

  it('shows takeaway when canTakeawayOrder is true', async () => {
    stubContext({ canTakeawayOrder: true })
    render(<TablesPage />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Takeaway' })).toBeInTheDocument()
    })
  })

  it('hides takeaway when takeaway capability is absent, even with billing', async () => {
    stubContext({ canSettlePayment: true, canTakeawayOrder: false })
    render(<TablesPage />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Hall A' })).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: 'Takeaway' })).not.toBeInTheDocument()
  })

  it('updates occupancy from realtime and reconciles after socket recovery', async () => {
    const unsubscribe = vi.fn()
    subscribeTableOccupancy.mockReturnValue(unsubscribe)
    stubContext()
    const { unmount } = render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T1/i })).toBeInTheDocument()
    })
    const [handleUpdate, reconcile] = subscribeTableOccupancy.mock.calls[0]
    const initialOrderLoads = getActiveTableOrders.mock.calls.length
    act(() => {
      handleUpdate({
        name: 'T1',
        occupied: 1,
        latest_invoice_time: '2026-12-02 11:32:10',
        restaurant_room: 'Hall A',
        branch: 'Main',
        disabled: 0,
      })
    })

    expect(screen.getByRole('button', { name: 'T1, Occupied' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'T2, Free' })).toBeInTheDocument()
    expect(getActiveTableOrders.mock.calls.length).toBeGreaterThan(initialOrderLoads)

    const initialTableLoads = getTables.mock.calls.length
    act(() => reconcile())
    await waitFor(() => expect(getTables.mock.calls.length).toBeGreaterThan(initialTableLoads))
    unmount()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('keeps the last browsed room selected after the page remounts', async () => {
    const user = userEvent.setup()
    stubContext({
      rooms: [{ name: null, branch: 'Main' }],
      multipleCashier: true,
    })
    getRooms.mockResolvedValue([
      { name: 'Hall A', branch: 'Main' },
      { name: 'Hall B', branch: 'Main' },
      { name: 'Hall C', branch: 'Main' },
    ])

    const first = render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Hall A' })).toHaveAttribute('data-selected', 'true')
    })

    await user.click(screen.getByRole('button', { name: 'Hall C' }))
    expect(screen.getByRole('button', { name: 'Hall C' })).toHaveAttribute('data-selected', 'true')
    expect(useServeStore.getState().lastBrowsedRoom).toBe('Hall C')
    first.unmount()

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Hall C' })).toHaveAttribute('data-selected', 'true')
    })
    expect(screen.getByRole('button', { name: 'Hall A' })).toHaveAttribute('data-selected', 'false')
  })

  it('falls back to the default room when the browsed room is no longer allowed', async () => {
    stubContext({
      rooms: [{ name: 'Hall B', branch: 'Main' }],
      multipleCashier: true,
    })
    getRooms.mockResolvedValue([
      { name: 'Hall A', branch: 'Main' },
      { name: 'Hall B', branch: 'Main' },
    ])
    useServeStore.setState({ lastBrowsedRoom: 'Hall A' })

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Hall B' })).toHaveAttribute('data-selected', 'true')
    })
    expect(screen.queryByRole('button', { name: 'Hall A' })).not.toBeInTheDocument()
  })

  afterEach(() => {
    useServeStore.setState({ lastBrowsedRoom: null })
  })
})

describe('TablesPage draft confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useServeStore.getState().discardDraft()
    useServeStore.setState({
      selectedTable: null,
      selectedRoom: null,
      draftTable: null,
      activeOrders: [],
      pendingSend: null,
      selectedOrderType: TAKEAWAY,
      posProfile: null,
    })
    getRooms.mockResolvedValue([{ name: 'Hall A', branch: 'Main' }])
    getTables.mockResolvedValue([
      {
        name: 'T1',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
      {
        name: 'T2',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
    ])
    getActiveTableOrders.mockResolvedValue(new Map())
    getUserFullNames.mockResolvedValue(new Map())
    stubContext({ canSettlePayment: true, canTakeawayOrder: true })
  })

  it('asks to discard table draft before opening takeaway, then starts clean takeaway', async () => {
    const user = userEvent.setup()
    await seedTableDraft()
    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Takeaway' })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Takeaway' }))
    expect(navigate).not.toHaveBeenCalled()

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Table T1 has changes you did not send/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Discard and open' }))

    expect(navigate).toHaveBeenCalledWith('/takeaway')
    const state = useServeStore.getState()
    expect(state.activeOrders).toHaveLength(0)
    expect(state.selectedOrderType).toBe(TAKEAWAY)
    expect(state.selectedTable).toBeNull()
    expect(state.selectedRoom).toBeNull()
  })

  it('asks to discard takeaway draft before opening another table', async () => {
    const user = userEvent.setup()
    await seedTakeawayDraft()
    // Stale room that must not leak into a confirmed switch without discard.
    useServeStore.setState({ selectedRoom: 'Hall Stale', selectedTable: 'T-STALE' })
    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T2/i })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: /T2/i }))
    expect(navigate).not.toHaveBeenCalled()

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Takeaway has changes you did not send/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Discard and open' }))

    expect(navigate).toHaveBeenCalledWith('/table/T2')
    expect(useServeStore.getState().activeOrders).toHaveLength(0)
    expect(useServeStore.getState().hasUnsentDraft()).toBe(false)
  })

  it('returns to the same takeaway draft without discard confirm', async () => {
    const user = userEvent.setup()
    await seedTakeawayDraft()
    useServeStore.setState({ selectedRoom: 'Hall Stale', selectedTable: 'T-STALE' })
    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Takeaway' })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Takeaway' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(navigate).toHaveBeenCalledWith('/takeaway')
    const state = useServeStore.getState()
    expect(state.activeOrders).toHaveLength(1)
    expect(state.draftTable).toBe(TAKEAWAY_DRAFT_KEY)
    expect(state.selectedTable).toBeNull()
    expect(state.selectedRoom).toBeNull()
  })

  it('blocks alternate table open when takeaway draft is uncertain (no discard)', async () => {
    const user = userEvent.setup()
    await seedTakeawayDraft()
    useServeStore.setState({ pendingSend: { request: {} as never, user: 'me', at: 0, unclear: true } })
    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T2/i })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: /T2/i }))

    expect(navigate).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Open Takeaway first.')
    expect(useServeStore.getState().pendingSend).not.toBeNull()
    expect(useServeStore.getState().activeOrders).toHaveLength(1)
    expect(useServeStore.getState().draftTable).toBe(TAKEAWAY_DRAFT_KEY)
  })
})

describe('TablesPage actions menu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useServeStore.getState().discardDraft()
    useServeStore.setState({
      selectedTable: null,
      selectedRoom: null,
      draftTable: null,
      activeOrders: [],
      pendingSend: null,
      selectedOrderType: TAKEAWAY,
      posProfile: null,
    })
    getRooms.mockResolvedValue([{ name: 'Hall A', branch: 'Main' }])
    getVacantTablesForBranch.mockResolvedValue([
      {
        name: 'T2',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
    ])
    getBranchCaptains.mockResolvedValue([{ name: 'captain2', label: 'Captain Two' }])
    mergeTablesBatch.mockResolvedValue(undefined)
    unmergeTables.mockResolvedValue(undefined)
    tableTransfer.mockResolvedValue(undefined)
    captainTransfer.mockResolvedValue(undefined)
  })

  it('exposes transfer table and transfer captain for an occupied table', async () => {
    const user = userEvent.setup()
    stubContext({ canTransferCaptain: true, canTransferTable: true, canAccessOther: true })
    getTables.mockResolvedValue([
      {
        name: 'T9',
        occupied: 1,
        latest_invoice_time: '2026-09-08 10:00:00',
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
    ])
    getActiveTableOrders.mockResolvedValue(
      new Map([
        [
          'T9',
          {
            invoiceName: 'INV-9',
            waiter: 'captain1',
            payable: 40,
          paidOnline: 0,
            invoicePrinted: false,
          },
        ],
      ])
    )
    getUserFullNames.mockResolvedValue(new Map([['captain1', 'Captain One']]))

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T9/i })).toBeInTheDocument()
    })

    const actions = screen.getAllByRole('button', { name: 'Table actions' })
    await user.click(actions[0])

    expect(screen.getByRole('button', { name: 'Move to another table' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Give to another captain' })).toBeInTheDocument()
  })

  it.each([
    ['Move to another table', /T2/, 'Move', /Check tables T9 and T2/, tableTransfer],
    ['Give to another captain', /Cara/, 'Hand over', /Check who has Table T9/, captainTransfer],
  ] as const)('%s without an answer closes and says what to check', async (menu, option, confirm, text, move) => {
    const user = userEvent.setup()
    stubContext({ canTransferCaptain: true, canTransferTable: true, canAccessOther: true })
    getTables.mockResolvedValue([
      { name: 'T9', occupied: 1, latest_invoice_time: null, is_take_away: 0, restaurant_room: 'Hall A', table_shape: 'Square' },
    ])
    getActiveTableOrders.mockResolvedValue(
      new Map([['T9', { invoiceName: 'INV-9', waiter: 'captain1', payable: 40, paidOnline: 0, invoicePrinted: false }]])
    )
    getUserFullNames.mockResolvedValue(new Map([['captain1', 'Captain One']]))
    getVacantTablesForBranch.mockResolvedValue([{ name: 'T2', restaurant_room: 'Hall A' }])
    getBranchCaptains.mockResolvedValue([{ name: 'cara', label: 'Cara' }])
    move.mockRejectedValue({ httpStatus: 0, message: 'Network Error' })

    render(<TablesPage />)
    await user.click(await screen.findByRole('button', { name: 'Table actions' }))
    await user.click(screen.getByRole('button', { name: menu }))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('button', { name: option }))
    const before = getTables.mock.calls.length
    await user.click(within(dialog).getByRole('button', { name: confirm }))
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(move).toHaveBeenCalledTimes(1)
    expect(getTables.mock.calls.length).toBeGreaterThan(before)
  })

  it('hides captain transfer without the capability', async () => {
    const user = userEvent.setup()
    stubContext({ canTransferCaptain: false, canTransferTable: true, canAccessOther: true })
    getTables.mockResolvedValue([
      {
        name: 'T9',
        occupied: 1,
        latest_invoice_time: '2026-09-08 10:00:00',
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
    ])
    getActiveTableOrders.mockResolvedValue(
      new Map([
        [
          'T9',
          {
            invoiceName: 'INV-9',
            waiter: 'captain1',
            payable: 40,
          paidOnline: 0,
            invoicePrinted: false,
          },
        ],
      ])
    )
    getUserFullNames.mockResolvedValue(new Map())

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T9/i })).toBeInTheDocument()
    })

    await user.click(screen.getAllByRole('button', { name: 'Table actions' })[0])

    expect(screen.getByRole('button', { name: 'Move to another table' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Give to another captain' })).not.toBeInTheDocument()
  })

  it('hides transfer table without the table-transfer capability', async () => {
    const user = userEvent.setup()
    stubContext({ canTransferCaptain: true, canTransferTable: false, canAccessOther: true })
    getTables.mockResolvedValue([
      {
        name: 'T9',
        occupied: 1,
        latest_invoice_time: '2026-09-08 10:00:00',
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
    ])
    getActiveTableOrders.mockResolvedValue(
      new Map([
        [
          'T9',
          {
            invoiceName: 'INV-9',
            waiter: 'captain1',
            payable: 40,
          paidOnline: 0,
            invoicePrinted: false,
          },
        ],
      ])
    )
    getUserFullNames.mockResolvedValue(new Map())

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T9/i })).toBeInTheDocument()
    })

    await user.click(screen.getAllByRole('button', { name: 'Table actions' })[0])

    expect(screen.queryByRole('button', { name: 'Move to another table' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Give to another captain' })).toBeInTheDocument()
  })

  it('runs merge from the table actions menu', async () => {
    const user = userEvent.setup()
    stubContext()
    getTables.mockResolvedValue([
      {
        name: 'T1',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
      {
        name: 'T2',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
    ])
    getActiveTableOrders.mockResolvedValue(new Map())
    getUserFullNames.mockResolvedValue(new Map())

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T1/i })).toBeInTheDocument()
    })

    const actionButtons = screen.getAllByRole('button', { name: 'Table actions' })
    await user.click(actionButtons[0])
    await user.click(screen.getByRole('button', { name: 'Merge tables' }))

    const dialog = await screen.findByRole('dialog', { name: 'merge-tables' })
    await user.click(within(dialog).getByRole('button', { name: /Confirm merge T1/i }))

    await waitFor(() => {
      expect(mergeTablesBatch).toHaveBeenCalledWith('T1', ['T2'])
    })
  })

  it('runs unmerge from the table actions menu', async () => {
    const user = userEvent.setup()
    stubContext()
    getTables.mockResolvedValue([
      {
        name: 'T1',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
        merged_with: 'T2',
      },
      {
        name: 'T2',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
        merged_with: 'T1',
      },
    ])
    getActiveTableOrders.mockResolvedValue(new Map())
    getUserFullNames.mockResolvedValue(new Map())

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByTitle('T1')).toBeInTheDocument()
    })

    const t1Card = screen.getByTitle('T1').closest('[role="button"]')
    expect(t1Card).not.toBeNull()
    await user.click(within(t1Card as HTMLElement).getByRole('button', { name: 'Table actions' }))
    await user.click(screen.getByRole('button', { name: 'Separate tables' }))

    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Separate' }))

    await waitFor(() => {
      expect(unmergeTables).toHaveBeenCalledWith('T1')
    })
  })

  it('keeps the tables on screen and says so when a refresh fails', async () => {
    const user = userEvent.setup()
    stubContext()
    getTables.mockResolvedValueOnce([
      { name: 'T1', occupied: 0, latest_invoice_time: null, is_take_away: 0, restaurant_room: 'Hall A', table_shape: 'Square' },
    ])
    getTables.mockRejectedValue(new Error('offline'))
    getActiveTableOrders.mockResolvedValue(new Map())
    getUserFullNames.mockResolvedValue(new Map())
    render(<TablesPage />)
    await screen.findByRole('button', { name: /T1/i })

    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Tables did not refresh')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /T1/i })).toBeInTheDocument()
  })

  it('asks for confirmation before logout', async () => {
    stubContext()
    getRooms.mockResolvedValue([])
    const user = userEvent.setup()

    render(<TablesPage />)

    const logoutBtn = screen.getByRole('button', { name: 'Log out' })
    expect(logoutBtn).toBeInTheDocument()

    await user.click(logoutBtn)

    expect(screen.getByText('You need your password to sign in again.')).toBeInTheDocument()
    const confirmBtn = within(screen.getByRole('dialog')).getByRole('button', { name: 'Log out' })
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' })
    expect(confirmBtn).toBeInTheDocument()
    expect(cancelBtn).toBeInTheDocument()

    await user.click(cancelBtn)
    await waitFor(() => {
      expect(screen.queryByText('You need your password to sign in again.')).not.toBeInTheDocument()
    })

    await user.click(logoutBtn)
    expect(screen.getByText('You need your password to sign in again.')).toBeInTheDocument()
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Log out' }))
  })
})

describe('TablesPage attention badge', () => {
  const ATTENTION_BADGE = /Needs attention/i

  const occupiedTable = (name: string, latestInvoiceTime: string) => ({
    name,
    occupied: 1,
    latest_invoice_time: latestInvoiceTime,
    is_take_away: 0,
    restaurant_room: 'Hall A',
    table_shape: 'Square',
  })

  /** "N minutes ago" as a bare HH:MM:SS table time, under the ambient clock. */
  const timeMinutesAgo = (minutes: number): string => {
    const d = new Date(Date.now() - minutes * 60_000)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }

  const setVisibilityState = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    useServeStore.getState().discardDraft()
    useServeStore.setState({
      selectedTable: null,
      selectedRoom: null,
      draftTable: null,
      activeOrders: [],
      pendingSend: null,
      selectedOrderType: TAKEAWAY,
      posProfile: null,
    })
    getRooms.mockResolvedValue([{ name: 'Hall A', branch: 'Main' }])
    getActiveTableOrders.mockResolvedValue(new Map())
    getUserFullNames.mockResolvedValue(new Map())
    getServerTime.mockResolvedValue({ message: new Date().toISOString() })
    stubContext()
  })

  it('flags occupied tables past the serve-store profile threshold', async () => {
    useServeStore.setState({ posProfile: { tableAttention: 15 } as never })
    getTables.mockResolvedValue([
      {
        name: 'T1',
        occupied: 0,
        latest_invoice_time: null,
        is_take_away: 0,
        restaurant_room: 'Hall A',
        table_shape: 'Square',
      },
      occupiedTable('T9', timeMinutesAgo(20)),
    ])

    render(<TablesPage />)

    const t9Card = await screen.findByRole('button', { name: /T9/i })
    expect(within(t9Card).getByText(ATTENTION_BADGE)).toBeInTheDocument()
    const t1Card = screen.getByRole('button', { name: /T1/i })
    expect(within(t1Card).queryByText(ATTENTION_BADGE)).toBeNull()
  })

  it('stays off without a positive profile threshold, then reacts when the store gains one', async () => {
    getTables.mockResolvedValue([occupiedTable('T9', timeMinutesAgo(20))])

    render(<TablesPage />)

    const t9Card = await screen.findByRole('button', { name: /T9/i })
    expect(within(t9Card).queryByText(ATTENTION_BADGE)).toBeNull()

    act(() => {
      useServeStore.setState({ posProfile: { tableAttention: 15 } as never })
    })
    await waitFor(() => {
      expect(within(t9Card).getByText(ATTENTION_BADGE)).toBeInTheDocument()
    })

    act(() => {
      useServeStore.setState({ posProfile: { tableAttention: 0 } as never })
    })
    await waitFor(() => {
      expect(within(t9Card).queryByText(ATTENTION_BADGE)).toBeNull()
    })
  })

  it('updates on the 30-second clock without requiring a table refetch', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 1, 12, 0, 0))
    try {
      useServeStore.setState({ posProfile: { tableAttention: 15 } as never })
      // 14m elapsed: under the threshold at mount and after the 15s poll,
      // over it only once the 30s attention clock has ticked.
      getTables.mockResolvedValue([occupiedTable('T9', '11:46:00')])
      getServerTime.mockRejectedValue(new Error('offline'))

      render(<TablesPage />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      const t9Card = screen.getByRole('button', { name: /T9/i })
      expect(within(t9Card).queryByText(ATTENTION_BADGE)).toBeNull()

      // No occupancy event arrives — badge must stay off.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      const afterPoll = screen.getByRole('button', { name: /T9/i })
      expect(within(afterPoll).queryByText(ATTENTION_BADGE)).toBeNull()

      // 30s attention clock tick crosses the threshold with no new data.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      const afterTick = screen.getByRole('button', { name: /T9/i })
      expect(within(afterTick).getByText(ATTENTION_BADGE)).toBeInTheDocument()
      expect(getServerTime).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshes immediately on visibility resume, ignores resumes while hidden, and cleans up on unmount', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 1, 12, 0, 0))
    try {
      useServeStore.setState({ posProfile: { tableAttention: 15 } as never })
      getTables.mockResolvedValue([occupiedTable('T9', '11:46:00')])
      getServerTime.mockRejectedValue(new Error('offline'))

      const { unmount } = render(<TablesPage />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      const t9Card = screen.getByRole('button', { name: /T9/i })
      expect(within(t9Card).queryByText(ATTENTION_BADGE)).toBeNull()

      // Time jumps while hidden; neither interval nor poll has fired, and a
      // hidden-tab visibilitychange must not tick.
      setVisibilityState('hidden')
      vi.setSystemTime(new Date(2026, 11, 1, 12, 2, 0))
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(within(screen.getByRole('button', { name: /T9/i })).queryByText(ATTENTION_BADGE)).toBeNull()

      // Becoming visible ticks immediately — 16m elapsed, no timer advance.
      setVisibilityState('visible')
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(
        within(screen.getByRole('button', { name: /T9/i })).getByText(ATTENTION_BADGE)
      ).toBeInTheDocument()

      const removeListenerSpy = vi.spyOn(document, 'removeEventListener')
      const clearIntervalSpy = vi.spyOn(window, 'clearInterval')
      unmount()
      expect(removeListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
      expect(clearIntervalSpy).toHaveBeenCalled()
      removeListenerSpy.mockRestore()
      clearIntervalSpy.mockRestore()

      // Post-unmount events and timer advances are inert (no crash, no work).
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(60_000)
      })
    } finally {
      vi.useRealTimers()
      Reflect.deleteProperty(document, 'visibilityState')
    }
  })

  it('applies the server-time offset from the existing endpoint (single call per screen load)', async () => {
    // 14m elapsed on the device clock: under the 15m threshold, but the
    // server clock runs 2m ahead, so the site-time elapsed is 16m.
    useServeStore.setState({ posProfile: { tableAttention: 15 } as never })
    getTables.mockResolvedValue([occupiedTable('T9', timeMinutesAgo(14))])
    getServerTime.mockResolvedValue({ message: new Date(Date.now() + 2 * 60_000).toISOString() })

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByText(ATTENTION_BADGE)).toBeInTheDocument()
    })
    expect(getServerTime).toHaveBeenCalledTimes(1)
    expect(getServerTime).toHaveBeenCalledWith('ury.ury.api.ury_server_time.get_server_time')
  })
})

describe('TablesPage disabled tables', () => {
  const tableRow = (name: string, extra?: Record<string, unknown>) => ({
    name,
    occupied: 0,
    latest_invoice_time: null,
    is_take_away: 0,
    restaurant_room: 'Hall A',
    table_shape: 'Square',
    ...extra,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    useServeStore.getState().discardDraft()
    useServeStore.setState({
      selectedTable: null,
      selectedRoom: null,
      draftTable: null,
      activeOrders: [],
      pendingSend: null,
      selectedOrderType: TAKEAWAY,
      posProfile: null,
    })
    getRooms.mockResolvedValue([{ name: 'Hall A', branch: 'Main' }])
    getActiveTableOrders.mockResolvedValue(new Map())
    getUserFullNames.mockResolvedValue(new Map())
    stubContext()
  })

  it('hides free disabled tables but keeps occupied disabled tables reachable for their active order', async () => {
    const user = userEvent.setup()
    getTables.mockResolvedValue([
      tableRow('T1'),
      tableRow('T-OFF', { disabled: 1 }),
      tableRow('T9', {
        disabled: 1,
        occupied: 1,
        latest_invoice_time: '2026-11-30 10:00:00',
      }),
    ])
    getActiveTableOrders.mockResolvedValue(
      new Map([
        [
          'T9',
          {
            invoiceName: 'INV-9',
            waiter: 'captain1',
            payable: 40,
          paidOnline: 0,
            invoicePrinted: false,
          },
        ],
      ])
    )

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T1/i })).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: /T-OFF/i })).not.toBeInTheDocument()

    // Occupied + disabled stays visible and opens the order (settle access).
    await user.click(screen.getByRole('button', { name: /T9/i }))
    expect(navigate).toHaveBeenCalledWith('/table/T9')
  })

  it('shows a disabled free table again once re-enabled (refresh reloads the floor)', async () => {
    const user = userEvent.setup()
    getTables
      .mockResolvedValueOnce([tableRow('T7', { disabled: 1 }), tableRow('T1')])
      .mockResolvedValue([tableRow('T7'), tableRow('T1')])

    render(<TablesPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T1/i })).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: /T7/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /T7/i })).toBeInTheDocument()
    })
  })
})
