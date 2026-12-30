import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PortalCheckoutScreen, { validateCheckout, type PortalCheckoutScreenProps } from './PortalCheckoutScreen'

const cartItems = [
  { item: { item: 'TEA', item_name: 'Tea', rate: 10, special_dish: 0, disabled: 0, item_image: null, course: null, course_label: null }, qty: 2 },
]

function setup(overrides: Partial<PortalCheckoutScreenProps> = {}) {
  const onSubmit = vi.fn()
  render(
    <PortalCheckoutScreen
      orderType="Delivery"
      cartItems={cartItems}
      cartCount={2}
      cartTotal={20}
      submitting={false}
      error={null}
      defaultDialCode="966"
      onSubmit={onSubmit}
      {...overrides}
    />,
  )
  return { onSubmit, user: userEvent.setup() }
}

describe('validateCheckout', () => {
  const ok = { name: ' Sam ', phone: '055 123 4567', address: ' 1 Main St ', area: '' }
  it('normalises the phone and trims text', () => {
    expect(validateCheckout(ok, 'Delivery', false, '966').fields).toEqual({
      name: 'Sam', phone: '+966551234567', loyalty_opt_in: true, address: '1 Main St',
    })
  })
  it('sends no address for pickup', () => {
    expect(validateCheckout(ok, 'Take Away', false, '966').fields).toEqual({ name: 'Sam', phone: '+966551234567', loyalty_opt_in: true })
  })
  it('requires an area only when the server offers areas', () => {
    expect(validateCheckout(ok, 'Delivery', true, '966').errors.area).toBeTruthy()
    expect(validateCheckout({ ...ok, area: 'Olaya' }, 'Delivery', true, '966').fields?.area).toBe('Olaya')
  })
  it('reports every missing field', () => {
    const { fields, errors } = validateCheckout({ name: '', phone: 'x', address: '', area: '' }, 'Delivery', false)
    expect(fields).toBeNull()
    expect(Object.keys(errors).sort()).toEqual(['address', 'name', 'phone'])
  })
})

describe('PortalCheckoutScreen', () => {
  beforeEach(() => localStorage.clear())

  it('submits valid delivery details once', async () => {
    const { onSubmit, user } = setup()
    await user.type(screen.getByLabelText('Name'), 'Sam')
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    await user.type(screen.getByLabelText('Delivery address'), '1 Main St')
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Sam', phone: '+966551234567', loyalty_opt_in: true, address: '1 Main St' })
  })

  it('does not submit and shows field errors for invalid input', async () => {
    const { onSubmit, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Enter your name.')).toBeInTheDocument()
    expect(screen.getByText('Enter your delivery address.')).toBeInTheDocument()
  })

  it('disables the button and ignores submits while pending', async () => {
    const { onSubmit } = setup({ submitting: true })
    const button = screen.getByRole('button', { name: 'Placing order…' })
    expect(button).toBeDisabled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('offers an area select when the server provides areas', async () => {
    const { onSubmit, user } = setup({ areas: [{ name: 'olaya', label: 'Olaya' }, { name: 'malaz' }] })
    expect(within(screen.getByLabelText('Area')).getAllByRole('option')).toHaveLength(3)
    await user.type(screen.getByLabelText('Name'), 'Sam')
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    await user.type(screen.getByLabelText('Delivery address'), 'x')
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).not.toHaveBeenCalled()
    await user.selectOptions(screen.getByLabelText('Area'), 'olaya')
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ area: 'olaya' }))
  })

  it('labels payment by order type and hides the address for pickup', () => {
    setup({ orderType: 'Take Away' })
    expect(screen.getByText('Pay at the counter')).toBeInTheDocument()
    expect(screen.queryByLabelText('Delivery address')).toBeNull()
  })

  it('labels delivery payment as cash on delivery', () => {
    setup()
    expect(screen.getByText('Cash on delivery')).toBeInTheDocument()
  })

  it('shows fee and minimum only when the server sent them', () => {
    setup()
    expect(screen.queryByTestId('delivery-fee')).toBeNull()
    expect(screen.queryByTestId('min-order')).toBeNull()
  })

  it('shows the fee and minimum from the server quote', () => {
    setup({ quote: { delivery_fee: 5, min_total: 40 } })
    expect(screen.getByTestId('delivery-fee')).toHaveTextContent('5')
    expect(screen.getByTestId('min-order')).toHaveTextContent('40')
  })

  it('shows the server refusal text in an alert', () => {
    setup({ error: { kind: 'server-message', message: 'The minimum order total is 40.0', retryable: false } })
    expect(screen.getByRole('alert')).toHaveTextContent('The minimum order total is 40.0')
  })

  it('shows the fee of the chosen area and the minimum', async () => {
    const { user } = setup({
      areas: [{ name: 'olaya', fee: 7 }, { name: 'malaz', fee: 12 }],
      quote: { delivery_fee: 5, min_total: 30 },
      currency: 'AED',
    })
    expect(screen.getByTestId('delivery-fee')).toHaveTextContent('5 AED')
    expect(screen.getByTestId('min-order')).toHaveTextContent('30 AED')
    await user.selectOptions(screen.getByLabelText('Area'), 'malaz')
    expect(screen.getByTestId('delivery-fee')).toHaveTextContent('12 AED')
  })

  it('sends the loyalty choice, checked by default', async () => {
    const { onSubmit, user } = setup()
    const box = screen.getByLabelText('Earn points with this order')
    expect(box).toBeChecked()
    await user.click(box)
    await user.type(screen.getByLabelText('Name'), 'Sam')
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    await user.type(screen.getByLabelText('Delivery address'), '1 Main St')
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ loyalty_opt_in: false }))
  })
})

describe('PortalCheckoutScreen phone verification', () => {
  beforeEach(() => localStorage.clear())

  const controller = (over: Partial<import('../../hooks/useOtpVerification').VerificationController> = {}) => ({
    enabled: true, required: false, codeLength: 6, status: 'idle' as const, error: null, secondsLeft: 0,
    verified: null, tokenFor: vi.fn().mockReturnValue(null), sendCode: vi.fn(), submitCode: vi.fn(),
    reset: vi.fn(), expire: vi.fn(), ...over,
  })

  it('shows no verification step when the server does not offer it', () => {
    setup({ orderType: 'Take Away' })
    expect(screen.queryByTestId('otp-step')).toBeNull()
  })

  it('places an unverified order without a token', async () => {
    const v = controller()
    const { onSubmit, user } = setup({ orderType: 'Take Away', verification: v })
    await user.type(screen.getByLabelText('Name'), 'Sam')
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Sam', phone: '+966551234567', loyalty_opt_in: true })
  })

  it('asks for a code only after a valid phone and sends it', async () => {
    const v = controller()
    const { user } = setup({ orderType: 'Take Away', verification: v })
    const btn = screen.getByRole('button', { name: 'Verify phone to earn points' })
    expect(btn).toBeDisabled()
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    await user.click(btn)
    expect(v.sendCode).toHaveBeenCalledWith('+966551234567')
  })

  it('shows the code entry with a resend countdown and submits the 6 digits', async () => {
    const v = controller({ status: 'code', secondsLeft: 12 })
    const { user } = setup({ orderType: 'Take Away', verification: v })
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    expect(screen.getByRole('button', { name: 'Resend code in 12s' })).toBeDisabled()
    const input = screen.getByLabelText(/6-digit code/)
    expect(input).toHaveAttribute('dir', 'ltr')
    await user.type(input, '12a3456')
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(v.submitCode).toHaveBeenCalledWith('+966551234567', '123456')
  })

  it('sends the token with the order and shows the member line', async () => {
    const v = controller({
      status: 'verified',
      verified: { phone: '+966551234567', member: { display_name: 'Sam', tier_label: 'Gold', balance: 3269 } },
      tokenFor: vi.fn().mockReturnValue('TOK'),
    })
    const { onSubmit, user } = setup({ orderType: 'Take Away', verification: v })
    await user.type(screen.getByLabelText('Name'), 'Sam')
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    expect(screen.getByTestId('otp-member').textContent).toMatch(/Sam · Gold · 3,269 points/)
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Sam', phone: '+966551234567', loyalty_opt_in: true, otp_token: 'TOK' })
  })

  it('prefills name and phone from a WhatsApp link session without a member summary', async () => {
    const v = controller({
      status: 'verified',
      verified: { phone: '+966551234567', member: null, name: 'Safwan', via: 'wa' },
      tokenFor: vi.fn().mockReturnValue('TOK'),
    })
    setup({ orderType: 'Take Away', verification: v })
    expect(screen.getByLabelText('Name')).toHaveValue('Safwan')
  })

  it('blocks submit when the server requires verification and there is none', async () => {
    const v = controller({ required: true })
    const { onSubmit, user } = setup({ orderType: 'Take Away', verification: v })
    await user.type(screen.getByLabelText('Name'), 'Sam')
    await user.type(screen.getByLabelText('Phone'), '0551234567')
    await user.click(screen.getByRole('button', { name: 'Place order' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getAllByText('Verify your phone to place this order.').length).toBeGreaterThan(0)
  })

  it('shows lockout and expiry text from the controller', () => {
    setup({ orderType: 'Take Away', verification: controller({ status: 'locked', error: 'Too many incorrect codes. Request a new code to try again.' }) })
    expect(screen.getByTestId('otp-error')).toHaveTextContent(/Too many incorrect codes/)
    expect(screen.getByRole('button', { name: 'Request a new code' })).toBeInTheDocument()
  })
})
