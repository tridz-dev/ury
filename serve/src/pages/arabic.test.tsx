import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import en from '../i18n/locales/en.json'
import ar from '../i18n/locales/ar.json'

/** Every name in this data is Arabic, so any Latin word on screen is a text of ours that was not translated. */
const { order, captain } = vi.hoisted(() => {
  const allowed = {
    view: true, modify: true, reduce_items: true, remove_items: false, transfer_table: true,
    transfer_captain: true, print_bill: true, reprint_kot: true, settle: false, cancel: true,
  }
  const line = { uniqueId: '1', id: '١', name: 'حساء', price: 12, baseQty: 2, curQty: 2, delta: 0, confirmedQty: 2 }
  return {
    order: {
      context: {
        table: { name: '٢', restaurant_room: 'الصالة' },
        order: {
          name: '١٠', waiter: 'سالم', custom_merged_tables: '', invoice_printed: 0, grand_total: 24,
          items: [{ name: 'أ', item_name: 'حساء', qty: 2, item_code: '١', rate: 12 }],
        },
        assignment: { waiter: 'سالم', is_mine: true },
        permissions: allowed,
      },
      permissions: allowed,
      isContextLoading: false,
      contextError: null as string | null,
      isOrderReady: true,
      alreadyOrderedLines: [line],
      newOrChangedLines: [{ ...line, uniqueId: '2', baseQty: 0, curQty: 1, delta: 1, confirmedQty: 0 }],
      reductionPendingLines: [{ ...line, uniqueId: '3', curQty: 1, delta: -1, confirmedQty: 1 }],
      refetchContext: vi.fn(),
      refreshContext: vi.fn().mockResolvedValue(null),
    },
    captain: {
      context: {
        user: 'سالم',
        pos_profile: { name: 'رئيسي', remove_items: false, custom_enable_multiple_cashier: false },
      },
      capabilities: {
        canTakeTableOrders: true, canTakeawayOrder: true, canAccessOtherCaptainsTables: false,
        canTransferCaptain: true, canTransferTable: true,
      },
      branch: 'المارينا',
      rooms: [{ name: 'الصالة', branch: 'المارينا' }],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    },
  }
})

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ table: '٢' }),
  useLocation: () => ({ pathname: '/table/٢' }),
}))
vi.mock('@ury/core', async () => ({
  ...(await vi.importActual<typeof import('@ury/core')>('@ury/core')),
  formatCurrency: (n: number) => `${n} د.إ`,
  call: { get: vi.fn().mockResolvedValue({}), post: vi.fn().mockResolvedValue({}) },
  subscribeTableOccupancy: () => () => undefined,
}))
vi.mock('../hooks/useCaptainContext', () => ({ useCaptainContext: () => captain }))
vi.mock('../hooks/useTableOrderContext', () => ({ useTableOrderContext: () => order }))
vi.mock('../lib/prepaid-api', () => ({
  CHECK_LIMIT_MS: 10_000,
  getBillTotals: vi.fn().mockRejectedValue(new Error('offline')),
  getOtherOpenBills: vi.fn().mockResolvedValue([
    { invoiceName: '١٣', printed: true, payable: 9, paidOnline: 3, lines: [{ name: '١', item_name: 'شاي', qty: 1, amount: 9 }] },
  ]),
  getOpenBillsPaidOnline: vi.fn().mockResolvedValue(new Map([['١٠', 10], ['١٢', 30], ['١٣', 0]])),
}))
vi.mock('../lib/cancel-api', () => ({ canCancelOrder: vi.fn().mockResolvedValue(true), cancelOrder: vi.fn() }))
vi.mock('../lib/table-api', async () => ({
  ...(await vi.importActual<typeof import('../lib/table-api')>('../lib/table-api')),
  getRooms: vi.fn().mockResolvedValue([{ name: 'الصالة', branch: 'المارينا' }]),
  getTables: vi.fn().mockResolvedValue(
    [0, 1, 1, 1].map((occupied, i) => ({
      name: `${'١٢٣٤'[i]}`, occupied, latest_invoice_time: occupied ? '2026-01-01 10:00:00' : null,
      is_take_away: 0, restaurant_room: 'الصالة', table_shape: 'Square', no_of_seats: 4,
    }))
  ),
}))
vi.mock('../lib/captain-table-api', async () => ({
  ...(await vi.importActual<typeof import('../lib/captain-table-api')>('../lib/captain-table-api')),
  getActiveTableOrders: vi.fn().mockResolvedValue(
    new Map([
      ['٢', { invoiceName: '١٠', waiter: 'سالم', payable: 24, paidOnline: 10, invoicePrinted: false }],
      ['٣', { invoiceName: '١١', waiter: 'نورة', payable: 24, paidOnline: null, invoicePrinted: true }],
      ['٤', { invoiceName: '١٢', waiter: 'نورة', payable: 24, paidOnline: 30, invoicePrinted: false,
        otherBills: [{ invoiceName: '١٣', waiter: 'نورة', payable: 9, paidOnline: 0, invoicePrinted: true }] }],
    ])
  ),
  getUserFullNames: vi.fn().mockResolvedValue(new Map([['نورة', 'نورة']])),
  getBranchCaptains: vi.fn().mockResolvedValue([]),
}))

import OrderPage from './Order'
import TablesPage from './Tables'
import { useServeStore } from '../store/serve-store'

function latinTexts(): string[] {
  const found = new Set<string>()
  const add = (text: string | null | undefined) => {
    if (text && /[A-Za-z]/.test(text)) found.add(text.trim())
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) add(walker.currentNode.textContent)
  document.querySelectorAll('[aria-label],[placeholder],[title]').forEach((node) => {
    for (const name of ['aria-label', 'placeholder', 'title']) add(node.getAttribute(name))
  })
  return [...found]
}

describe('the captain screens in Arabic', () => {
  beforeAll(() => initI18n('ar'))
  afterAll(() => initI18n('en'))
  beforeEach(() => {
    useServeStore.setState({
      posProfile: { name: 'رئيسي', branch: 'المارينا', tableAttention: 10 },
      menuItems: [{ id: '١', item: '١', item_name: 'حساء', name: 'حساء', price: 12, image: null, course: 'مقبلات', disabled: 0, special_dish: 1 }],
      categories: [{ name: 'مقبلات', label: 'مقبلات' }],
      fetchMenuItems: vi.fn().mockResolvedValue(undefined),
      orderId: '١٠',
      isUpdatingOrder: true,
    } as never)
  })

  it('has the same keys in both languages', () => {
    for (const group of ['common', 'serve', 'ops', 'paid_online'] as const) {
      expect(Object.keys(ar[group]).sort()).toEqual(Object.keys(en[group]).sort())
    }
  })

  it('leaves no English on Tables, its menus and its messages', async () => {
    const user = userEvent.setup()
    render(<TablesPage />)
    await screen.findByRole('button', { name: /^٢/ })
    expect(latinTexts()).toEqual([])
    await user.click(screen.getAllByRole('button', { name: 'إجراءات الطاولة' })[1])
    await waitFor(() => expect(screen.getByRole('button', { name: 'نقل إلى طاولة أخرى' })).toBeInTheDocument())
    expect(latinTexts()).toEqual([])
    await user.click(screen.getByRole('button', { name: /^٣/ }))
    expect(screen.getByText('هذه الطاولة مع نورة.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'المزيد' }))
    expect(screen.getByRole('button', { name: 'تسجيل الخروج' })).toBeInTheDocument()
    expect(latinTexts()).toEqual([])
  })

  it('leaves no English on Order, its open line, its menu and the dishes', async () => {
    const user = userEvent.setup()
    render(<OrderPage />)
    await user.click(screen.getAllByRole('button', { name: /حساء/ })[0])
    expect(screen.getByTestId('line-controls')).toBeInTheDocument()
    expect(latinTexts()).toEqual([])
    await user.click(screen.getByRole('button', { name: 'المزيد' }))
    expect(screen.getByRole('button', { name: 'طباعة الفاتورة' })).toBeInTheDocument()
    expect(latinTexts()).toEqual([])
    await user.click(screen.getByRole('button', { name: 'القائمة' }))
    expect(screen.getByPlaceholderText('ابحث في القائمة')).toBeInTheDocument()
    expect(latinTexts()).toEqual([])
  })
})
