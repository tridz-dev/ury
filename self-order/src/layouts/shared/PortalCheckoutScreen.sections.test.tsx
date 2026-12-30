import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../../i18n'
import type { VerificationController } from '../../hooks/useOtpVerification'
import type { QuoteResponse } from '../../lib/checkoutQuote'
import PortalCheckoutScreen, { type PortalCheckoutScreenProps } from './PortalCheckoutScreen'

const fetchQuote = vi.fn()
vi.mock('../../lib/checkoutQuote', async (orig) => ({
  ...(await orig<typeof import('../../lib/checkoutQuote')>()),
  fetchQuote: (...a: unknown[]) => fetchQuote(...a),
}))

const cartItems = [
  { item: { item: 'TEA', item_name: 'Tea', rate: 10, special_dish: 0, disabled: 0, item_image: null, course: null, course_label: null }, qty: 2 },
]

function baseQuote(over: Partial<QuoteResponse> = {}): QuoteResponse {
  return {
    quote_id: 'q1',
    currency: 'SAR',
    subtotal: '20.00',
    charges: [
      { code: 'delivery', label: 'Delivery fee', amount: '5.00' },
      { code: 'tax', label: 'VAT 15%', amount: '3.75' },
    ],
    discounts: [],
    savings: '0',
    total: '28.75',
    min_order: null,
    delivery: { in_area: true, fee: '5.00', eta_seconds: 1800 },
    tip_options: { presets: [{ kind: 'percent', value: '10', label: '10%' }], custom_max: '50' },
    benefits: {
      applied: [],
      available: [{ kind: 'coupon', ref: 'SAVE5', title: '5 off', eligible: true, savings: '5.00' }],
      points: { balance: 500, step: 100, max_for_cart: 300, value_per_step: '1.00', applied: 0, applied_value: '0' },
    },
    rewards_preview: { points_estimate: 20 },
    ...over,
  }
}

const verified: VerificationController = {
  enabled: true,
  required: false,
  status: 'verified',
  verified: { phone: '+966551234567' },
  tokenFor: (p: string) => (p === '+966551234567' ? 'tok' : null),
  expire: vi.fn(),
} as unknown as VerificationController

function setup(over: Partial<PortalCheckoutScreenProps> = {}, locale: 'en' | 'ar' = 'en') {
  const onSubmit = vi.fn()
  render(
    <I18nProvider locale={locale}>
      <PortalCheckoutScreen
        orderType="Delivery"
        cartItems={cartItems}
        cartCount={2}
        cartTotal={20}
        submitting={false}
        error={null}
        defaultDialCode="966"
        session="S1"
        checkout={{ endpoints: { quote: 'x.quote' }, notes_max_length: 140, legal_url: '/terms', contactless_enabled: true, provider_label: 'Test pay' }}
        onlineAvailable
        onSubmit={onSubmit}
        {...over}
      />
    </I18nProvider>,
  )
  return { onSubmit, user: userEvent.setup() }
}

describe('PortalCheckoutScreen sections', () => {
  beforeEach(() => {
    localStorage.clear()
    fetchQuote.mockReset()
    fetchQuote.mockResolvedValue(baseQuote())
  })

  it('shows the server breakdown, ETA, tip, notes, legal and pay bar', async () => {
    setup()
    expect(await screen.findByTestId('co-total')).toHaveTextContent('28.75')
    expect(screen.getByTestId('delivery-fee')).toHaveTextContent('5 SAR')
    expect(screen.getByTestId('co-charge-tax')).toHaveTextContent('VAT 15%')
    expect(screen.getByTestId('co-time')).toHaveTextContent('about 30 min')
    expect(screen.getByTestId('co-tip')).toBeInTheDocument()
    expect(screen.getByTestId('co-notes')).toBeInTheDocument()
    expect(screen.getByTestId('co-legal')).toBeInTheDocument()
    expect(screen.getByTestId('co-earn')).toHaveTextContent('You will earn 20 points')
    expect(screen.getByRole('button', { name: /Pay/ })).toHaveTextContent('28.75')
  })

  it('hides coupons and points until the member is identified', async () => {
    setup()
    await screen.findByTestId('co-offers')
    expect(screen.queryByText('Apply a coupon')).not.toBeInTheDocument()
    expect(screen.getByText('Verify your phone to use coupons and points')).toBeInTheDocument()
  })

  it('hides offers with the no-op rewards adapter', async () => {
    fetchQuote.mockResolvedValue(baseQuote({ benefits: null, rewards_preview: null }))
    setup()
    await screen.findByTestId('co-total')
    expect(screen.queryByTestId('co-offers')).not.toBeInTheDocument()
  })

  it('applies a coupon and points for a member and re-quotes', async () => {
    const { user } = setup({ verification: verified })
    await user.click(await screen.findByText('Apply a coupon'))
    const sheet = screen.getByTestId('co-coupon-sheet')
    await user.click(within(sheet).getByText('5 off'))
    await waitFor(() =>
      expect(fetchQuote).toHaveBeenLastCalledWith('x.quote', 'S1', expect.objectContaining({ benefits: { coupon_code: 'SAVE5' }, otp_token: 'tok' })),
    )
    await user.click(screen.getByRole('switch', { name: /Use points/ }))
    await waitFor(() =>
      expect(fetchQuote).toHaveBeenLastCalledWith('x.quote', 'S1', expect.objectContaining({ benefits: { coupon_code: 'SAVE5', points: 300 } })),
    )
  })

  it('shows an invalid coupon reason and savings', async () => {
    fetchQuote.mockResolvedValue(
      baseQuote({
        savings: '5.00',
        discounts: [{ source: 'coupon', ref: 'X', label: 'Coupon X', amount: '5.00' }],
        benefits: { applied: [{ kind: 'coupon', ref: 'BAD', label: 'BAD', amount: '0', status: 'invalid', reason: 'Expired' }], available: [], points: null },
      }),
    )
    setup({ verification: verified })
    expect(await screen.findByText('Expired')).toBeInTheDocument()
    expect(screen.getByTestId('co-savings')).toHaveTextContent('You save')
    expect(screen.getByTestId('co-discount-coupon')).toHaveTextContent('−')
  })

  it('blocks placing when out of area or below minimum', async () => {
    fetchQuote.mockResolvedValue(baseQuote({ delivery: { in_area: false, fee: '0' }, min_order: { amount: '50', short_by: '30' } }))
    setup({ onSwitchToPickup: vi.fn() })
    expect(await screen.findByTestId('co-out-of-area')).toBeInTheDocument()
    expect(screen.getByTestId('co-short-by')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Pay/ })).toBeDisabled()
  })

  it('sends tip, notes, contactless, payment and quote id on submit', async () => {
    const { onSubmit, user } = setup()
    await screen.findByTestId('co-total')
    await user.click(screen.getByRole('radio', { name: '10%' }))
    await user.type(screen.getByPlaceholderText('Add instructions for the kitchen'), 'No onion')
    await user.click(screen.getByRole('switch', { name: 'Leave at the door' }))
    await user.click(screen.getByRole('radio', { name: /Cash on delivery/ }))
    await user.type(screen.getByLabelText('Name'), 'Sam')
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    await user.type(screen.getByLabelText('Delivery address'), '1 Main St')
    await waitFor(() => expect(fetchQuote).toHaveBeenLastCalledWith('x.quote', 'S1', expect.objectContaining({ tip: { kind: 'percent', value: '10' } })))
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: 'No onion',
        tip: JSON.stringify({ kind: 'percent', value: '10' }),
        contactless: 1,
        payment_method: 'counter',
        quote_id: 'q1',
      }),
    )
  })

  it('renders Arabic labels', async () => {
    setup({}, 'ar')
    expect(await screen.findByText('ملخص الطلب')).toBeInTheDocument()
    expect(screen.getByLabelText('الاسم')).toBeInTheDocument()
  })

  it('without a quote endpoint keeps the preview and hides quote sections', () => {
    setup({ checkout: null, onlineAvailable: false })
    expect(fetchQuote).not.toHaveBeenCalled()
    expect(screen.queryByTestId('co-tip')).not.toBeInTheDocument()
    expect(screen.getByText('Cash on delivery')).toBeInTheDocument()
  })
})
