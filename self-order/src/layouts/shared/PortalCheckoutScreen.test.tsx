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
