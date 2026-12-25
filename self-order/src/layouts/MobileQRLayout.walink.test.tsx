import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.fn()
const verification = vi.fn()
const listMyOrders = vi.fn()
vi.mock('../hooks/useOrderingSession', () => ({ useOrderingSession: () => session() }))
vi.mock('../hooks/useOtpVerification', () => ({ useOtpVerification: () => verification() }))
vi.mock('../hooks/useIdleReset', () => ({ useIdleReset: vi.fn() }))
vi.mock('../hooks/useOrderTracking', () => ({ useOrderTracking: () => ({ status: null, stage: 'received', error: null }) }))
vi.mock('../lib/account', () => ({
  listMyOrders: (...a: unknown[]) => listMyOrders(...a),
  reorderPayload: vi.fn(),
  listAddresses: vi.fn().mockResolvedValue({ addresses: [] }),
}))
vi.mock('@ury/core', () => ({ call: { post: vi.fn() }, parseFrappeError: (_e: unknown, f = '') => f }))

import MobileQRLayout from './MobileQRLayout'
import { resetWaLinkForTest } from '../lib/waLink'

const otp = { enabled: true, request: 'r', verify: 'v', account: { orders: 'o', addresses: 'a' } }
function hook() {
  return {
    context: {
      session: 'S', source: 'Web', branch: 'B', company: 'C', table: null, order_type: 'Take Away', layout: 'Mobile',
      session_idle_timeout_minutes: 30, capabilities: {}, portal: { otp, currency: 'AED', default_dial_code: '971' },
    },
    menu: [], order: null, orderStatus: null, cart: {}, loading: false, submitting: false, error: null,
    billRequested: false, paymentRequest: null, payingOnline: false, screen: 'status', detailItemCode: null,
    addToCart: vi.fn(), decrementCart: vi.fn(), submitCart: vi.fn(), handleRequestBill: vi.fn(), payOnline: vi.fn(),
    resetSession: vi.fn(), isPortal: true, orderError: null, goToStatusPage: vi.fn(), startNewOrder: vi.fn(),
    needsMode: false, entry: { target: 'B' }, chooseMode: vi.fn(), cartItems: [], cartCount: 0, cartTotal: 0,
    goToMenu: vi.fn(), goToDetail: vi.fn(), goToCart: vi.fn(), fillCart: vi.fn(), goToCheckout: vi.fn(), goToStatus: vi.fn(),
  }
}
const member = { display_name: 'Aisha', tier_label: 'Gold', balance: 1250 }
function ctrl(over: Record<string, unknown> = {}) {
  return {
    enabled: true, required: false, codeLength: 6, status: 'verified', error: null, secondsLeft: 0, restoring: false,
    verified: { phone: '+971550000001', member, via: 'wa' }, tokenFor: () => 'TOK', sendCode: vi.fn(), submitCode: vi.fn(),
    reset: vi.fn(), expire: vi.fn(), ...over,
  }
}
const land = (search: string) => window.history.replaceState(null, '', `/ury/order${search}`)

describe('MobileQRLayout one-tap WhatsApp link destinations', () => {
  beforeEach(() => {
    resetWaLinkForTest()
    session.mockReturnValue(hook())
    verification.mockReturnValue(ctrl())
    listMyOrders.mockReset().mockResolvedValue({
      orders: [
        { order: 'SC-1', placed_at: '2026-12-20 10:00', status: 'completed', points_earned: 5, can_cancel: false },
        { order: 'SC-2', placed_at: '2026-12-21 10:00', status: 'completed', points_earned: 9, can_cancel: false },
      ],
    })
  })
  afterEach(() => land(''))

  it('?order= opens My orders with that order first and marked, and cleans the URL', async () => {
    land('?order=SC-2')
    render(<MobileQRLayout />)
    const rows = await screen.findAllByTestId('order-row')
    expect(rows[0]).toHaveTextContent('SC-2')
    expect(rows[0]).toHaveAttribute('aria-current', 'true')
    expect(window.location.search).toBe('')
  })

  it('?view=points and ?view=card show the member summary', async () => {
    land('?view=points')
    const { unmount } = render(<MobileQRLayout />)
    expect(await screen.findByTestId('member-points')).toHaveTextContent('1,250 points')
    expect(screen.getByText('Aisha')).toBeInTheDocument()
    unmount()
    resetWaLinkForTest()
    land('?view=card')
    render(<MobileQRLayout />)
    expect(await screen.findByTestId('member-card')).toHaveTextContent('Gold')
  })

  it('?voucher= shows the voucher landing', async () => {
    land('?voucher=V-77')
    render(<MobileQRLayout />)
    expect(await screen.findByTestId('member-voucher-ref')).toHaveTextContent('V-77')
  })

  it('while the link session is read it shows neither the sign-in form nor the account', async () => {
    verification.mockReturnValue(ctrl({ status: 'idle', verified: null, tokenFor: () => null, restoring: true }))
    land('?view=points')
    render(<MobileQRLayout />)
    expect(await screen.findByTestId('account-restoring')).toBeInTheDocument()
    expect(screen.queryByTestId('account-verify')).toBeNull()
  })

  it('a signed-out landing (expired link session) asks for the code on the destination', async () => {
    verification.mockReturnValue(ctrl({ status: 'idle', verified: null, tokenFor: () => null }))
    land('?order=SC-2')
    render(<MobileQRLayout />)
    expect(await screen.findByTestId('account-verify')).toBeInTheDocument()
  })
})
