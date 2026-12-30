import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.fn()
const verification = vi.fn()
const listMyOrders = vi.fn()
const reorderPayload = vi.fn()
vi.mock('../hooks/useOrderingSession', () => ({ useOrderingSession: () => session() }))
vi.mock('../hooks/useOtpVerification', () => ({ useOtpVerification: () => verification() }))
vi.mock('../hooks/useIdleReset', () => ({ useIdleReset: vi.fn() }))
const orderStatus = vi.fn()
vi.mock('../hooks/useOrderTracking', () => ({ useOrderTracking: () => ({ status: orderStatus(), statusAt: orderStatus() ? Date.now() + 1 : 0, stage: 'received', error: null }) }))
vi.mock('../lib/account', () => ({
  listMyOrders: (...a: unknown[]) => listMyOrders(...a),
  reorderPayload: (...a: unknown[]) => reorderPayload(...a),
  listAddresses: vi.fn().mockResolvedValue({ addresses: [] }),
}))
vi.mock('@ury/core', () => ({
  call: { post: vi.fn() },
  parseFrappeError: (e: unknown, f = '') => (e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : f),
}))

import MobileQRLayout from './MobileQRLayout'

const otp = {
  enabled: true, request: 'r', verify: 'v',
  account: { orders: 'o', reorder: 'ro', addresses: 'a', save_address: 's', delete_address: 'd', cancel: 'c' },
}
const item = { item: 'TEA', item_name: 'Tea', rate: 10, special_dish: 0, disabled: 0, item_image: null, course: null, course_label: null }
const fillCart = vi.fn()
const goToCart = vi.fn()

function hook(over: Record<string, unknown> = {}) {
  return {
    context: {
      session: 'S', source: 'Web', branch: 'B', company: 'C', table: null, order_type: 'Take Away', layout: 'Mobile',
      session_idle_timeout_minutes: 30, capabilities: {}, portal: { otp, currency: 'AED', default_dial_code: '971' },
    },
    menu: [item], order: null, orderStatus: null, cart: {}, loading: false, submitting: false, error: null,
    billRequested: false, paymentRequest: null, payingOnline: false, screen: 'status', detailItemCode: null,
    addToCart: vi.fn(), decrementCart: vi.fn(), submitCart: vi.fn(), handleRequestBill: vi.fn(), payOnline: vi.fn(),
    resetSession: vi.fn(), isPortal: true, orderError: null, goToStatusPage: vi.fn(), startNewOrder: vi.fn(),
    needsMode: false, entry: { target: 'B' }, chooseMode: vi.fn(), cartItems: [], cartCount: 0, cartTotal: 0,
    goToMenu: vi.fn(), goToDetail: vi.fn(), goToCart, fillCart, goToCheckout: vi.fn(), goToStatus: vi.fn(),
    ...over,
  }
}
function ctrl(over: Record<string, unknown> = {}) {
  return {
    enabled: true, required: false, codeLength: 6, status: 'verified', error: null, secondsLeft: 0,
    verified: { phone: '+971550000001' }, tokenFor: () => 'TOK', sendCode: vi.fn(), submitCode: vi.fn(),
    reset: vi.fn(), expire: vi.fn(), ...over,
  }
}

describe('MobileQRLayout account screens (portal)', () => {
  beforeEach(() => {
    localStorage.clear()
    orderStatus.mockReset().mockReturnValue(null)
    fillCart.mockReset()
    goToCart.mockReset()
    session.mockReturnValue(hook())
    verification.mockReturnValue(ctrl())
    listMyOrders.mockReset().mockResolvedValue({
      orders: [{ order: 'SC-1', placed_at: '2026-12-21 10:00', status: 'completed', total: 20, points_earned: 20, can_cancel: false }],
    })
    reorderPayload.mockReset().mockResolvedValue({ order: 'SC-1', items: [{ item: 'TEA', item_name: 'Tea', qty: 2 }, { item: 'GONE', item_name: 'Old', qty: 1 }], unavailable: [] })
  })

  it('opens My orders from the status page once verified, and reorders into the cart', async () => {
    const user = userEvent.setup()
    render(<MobileQRLayout />)
    await user.click(screen.getByRole('button', { name: 'My orders' }))
    expect(await screen.findByTestId('order-row')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reorder' }))
    await waitFor(() => expect(fillCart).toHaveBeenCalled())
    const cart = fillCart.mock.calls[0][0]
    expect(cart.TEA.qty).toBe(2)
    expect(screen.getByTestId('reorder-unavailable')).toHaveTextContent('Old')
    await user.click(screen.getByRole('button', { name: 'View cart' }))
    expect(goToCart).toHaveBeenCalled()
  })

  it('opens Saved addresses from the status page', async () => {
    const user = userEvent.setup()
    render(<MobileQRLayout />)
    await user.click(screen.getByRole('button', { name: 'Saved addresses' }))
    expect(await screen.findByTestId('addresses-empty')).toBeInTheDocument()
  })

  it('offers no account entry points before the phone is verified', () => {
    verification.mockReturnValue(ctrl({ status: 'idle', verified: null, tokenFor: () => null }))
    render(<MobileQRLayout />)
    expect(screen.queryByRole('button', { name: 'My orders' })).toBeNull()
  })

  it('offers none when the server named no account endpoints', () => {
    const h = hook()
    h.context.portal = { otp: { enabled: true, request: 'r', verify: 'v' }, currency: 'AED', default_dial_code: '971' } as never
    session.mockReturnValue(h)
    render(<MobileQRLayout />)
    expect(screen.queryByRole('button', { name: 'My orders' })).toBeNull()
  })

  it('prompts to verify again when the token expires while a screen is open', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<MobileQRLayout />)
    await user.click(screen.getByRole('button', { name: 'My orders' }))
    await screen.findByTestId('order-row')
    verification.mockReturnValue(ctrl({ status: 'expired', verified: null, tokenFor: () => null, error: 'Your phone verification has expired. Please verify again.' }))
    rerender(<MobileQRLayout />)
    expect(await screen.findByTestId('account-verify')).toBeInTheDocument()
    expect(screen.queryByTestId('order-row')).toBeNull()
  })

  it('goes back to the status page', async () => {
    const user = userEvent.setup()
    render(<MobileQRLayout />)
    await user.click(screen.getByRole('button', { name: 'My orders' }))
    await user.click(await screen.findByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'My orders' })).toBeInTheDocument()
  })

  it('a paid order stays paid after a reload and takes no more items, until more is due', async () => {
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const payment = { payment: 'PAY-1', provider: 'mock', amount: { amount: '25.00', currency: 'AED' } }
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      reply({ message: { ...payment, state: url.includes('mock_checkout') ? 'CAPTURED' : 'CREATED' } })))
    const show = (grand_total: number) => {
      const h = hook({ order: { invoice: 'INV-1', items: [], grand_total, billed: false } })
      h.context.capabilities = { add_to_running_table_enabled: true } as never
      Object.assign(h.context.portal, {
        payment: { provider: 'mock', environment: 'test', order_types: [], endpoints: { create: 'p.create', status: 'p.status', mock_checkout: 'p.mock_checkout' } },
      })
      session.mockReturnValue(h)
      return render(<MobileQRLayout />)
    }
    const user = userEvent.setup()
    const first = show(25)
    expect(screen.getByRole('button', { name: 'Add more items' })).toBeInTheDocument()
    await user.click(screen.getByTestId('payment-start'))
    await user.click(await screen.findByTestId('mockpay-pay'))
    expect(await screen.findByTestId('payment-paid')).toHaveTextContent('Paid AED 25.00.')
    expect(screen.queryByRole('button', { name: 'Add more items' })).toBeNull()
    first.unmount()
    const second = show(25)
    expect(screen.getByTestId('payment-paid')).toHaveTextContent('Paid. Thank you!')
    expect(screen.queryByRole('button', { name: 'Add more items' })).toBeNull()
    second.unmount()
    // Refunded since, or a round was added: the server's later answer counts.
    orderStatus.mockReturnValue({ session_status: 'Active', invoice: 'INV-1', fully_paid_online: false })
    const third = show(25)
    expect(screen.getByTestId('payment-start')).toBeInTheDocument()
    third.unmount()
    orderStatus.mockReturnValue(null)
    show(40)
    expect(screen.getByTestId('payment-start')).toBeInTheDocument()
    vi.unstubAllGlobals()
  })

  it('shows an order paid on another device as paid, once the server says so', () => {
    const h = hook({ order: { invoice: 'INV-1', items: [], grand_total: 25, billed: false } })
    h.context.capabilities = { add_to_running_table_enabled: true } as never
    Object.assign(h.context.portal, { payment: { provider: 'mock', environment: 'test', order_types: [], endpoints: { create: 'p.create', status: 'p.status' } } })
    session.mockReturnValue(h)
    const { rerender } = render(<MobileQRLayout />)
    expect(screen.getByTestId('payment-start')).toBeInTheDocument()
    orderStatus.mockReturnValue({ session_status: 'Active', invoice: 'INV-1', fully_paid_online: true })
    rerender(<MobileQRLayout />)
    expect(screen.getByTestId('payment-paid')).toHaveTextContent('Paid. Thank you!')
    expect(screen.queryByTestId('payment-start')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add more items' })).toBeNull()
  })

  it.each([true, false])('the order page follows an Arabic browser (portal: %s)', (isPortal) => {
    vi.stubGlobal('navigator', { ...navigator, language: 'ar-AE' })
    session.mockReturnValue(hook({ isPortal }))
    render(<MobileQRLayout />)
    expect(screen.getByTestId('status-heading')).toHaveTextContent('تم تأكيد طلبك')
    expect(screen.getByTestId('status-heading').closest('[dir]')).toHaveAttribute('dir', 'rtl')
    vi.unstubAllGlobals()
  })

  it('does not offer the account screens outside portal mode', () => {
    const h = hook({ isPortal: false })
    h.context.source = 'QR'
    session.mockReturnValue(h)
    render(<MobileQRLayout />)
    expect(screen.queryByRole('button', { name: 'My orders' })).toBeNull()
  })
})
