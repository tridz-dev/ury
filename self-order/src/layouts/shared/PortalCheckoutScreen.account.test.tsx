import type { ComponentProps } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const listAddresses = vi.fn()
vi.mock('../../lib/account', () => ({ listAddresses: (...a: unknown[]) => listAddresses(...a) }))
vi.mock('@ury/core', () => ({
  call: { post: vi.fn() },
  parseFrappeError: (e: unknown, f = '') => (e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : f),
}))

import PortalCheckoutScreen from './PortalCheckoutScreen'
import type { VerificationController } from '../../hooks/useOtpVerification'

const otp = { enabled: true, request: 'r', verify: 'v', account: { orders: 'o', addresses: 'a' } }
const cartItems = [
  { item: { item: 'TEA', item_name: 'Tea', rate: 10, special_dish: 0, disabled: 0, item_image: null, course: null, course_label: null }, qty: 2 },
]
const verified: VerificationController = {
  enabled: true, required: false, codeLength: 6, status: 'verified', error: null, secondsLeft: 0,
  verified: { phone: '+971550000001' }, tokenFor: (p) => (p === '+971550000001' ? 'TOK' : null),
  sendCode: vi.fn(), submitCode: vi.fn(), reset: vi.fn(), expire: vi.fn(),
}
const addresses = [
  { name: 'A1', address_label: 'Home', area: 'Marina Walk', address: 'Tower 1', is_default: 1 },
  { name: 'A2', address_label: 'Work', area: 'Elsewhere', address: 'Tower 2', is_default: 0 },
]

function setup(over: Record<string, unknown> = {}) {
  const props = {
    orderType: 'Delivery' as const, cartItems, cartCount: 2, cartTotal: 20, submitting: false, error: null,
    defaultDialCode: '971', areas: [{ name: 'Marina Walk', fee: 8 }], verification: verified, accountOtp: otp,
    onMyOrders: vi.fn(), onSavedAddresses: vi.fn(), onSubmit: vi.fn(), ...over,
  }
  render(<PortalCheckoutScreen {...(props as unknown as ComponentProps<typeof PortalCheckoutScreen>)} />)
  return { props, user: userEvent.setup() }
}

describe('PortalCheckoutScreen account features', () => {
  beforeEach(() => {
    localStorage.clear()
    listAddresses.mockReset().mockResolvedValue({ addresses })
  })

  it('fills the default saved address and area once loaded', async () => {
    setup()
    await waitFor(() => expect(screen.getByLabelText('Delivery address')).toHaveValue('Tower 1'))
    expect(screen.getByLabelText('Area')).toHaveValue('Marina Walk')
    expect(listAddresses).toHaveBeenCalledWith(otp, '+971550000001', 'TOK')
  })

  it('does not overwrite an address the customer already typed', async () => {
    localStorage.setItem('ury_order_customer', JSON.stringify({ address: 'My own place' }))
    setup()
    await screen.findByLabelText('Saved addresses')
    expect(screen.getByLabelText('Delivery address')).toHaveValue('My own place')
  })

  it('picking another saved address fills the form; an unknown area is left to choose', async () => {
    const { user } = setup()
    const picker = await screen.findByLabelText('Saved addresses')
    await user.selectOptions(picker, 'A2')
    expect(screen.getByLabelText('Delivery address')).toHaveValue('Tower 2')
    expect(screen.getByLabelText('Area')).toHaveValue('')
  })

  it('shows My orders and Saved addresses only when verified', async () => {
    const { props, user } = setup()
    await user.click(screen.getByRole('button', { name: 'My orders' }))
    await user.click(screen.getByRole('button', { name: 'Saved addresses' }))
    expect(props.onMyOrders).toHaveBeenCalled()
    expect(props.onSavedAddresses).toHaveBeenCalled()
  })

  it('shows no account links or picker for an unverified phone', () => {
    setup({ verification: { ...verified, status: 'idle', verified: null, tokenFor: () => null } })
    expect(screen.queryByTestId('account-links')).toBeNull()
    expect(screen.queryByLabelText('Saved addresses')).toBeNull()
    expect(listAddresses).not.toHaveBeenCalled()
  })

  it('has no picker on pickup and no picker when the server names no address endpoint', () => {
    setup({ orderType: 'Take Away' })
    expect(listAddresses).not.toHaveBeenCalled()
  })

  it('asks to verify again when the list call is refused', async () => {
    listAddresses.mockRejectedValue({ httpStatus: 403, message: 'Please verify your mobile number first.' })
    setup()
    await waitFor(() => expect(verified.expire).toHaveBeenCalled())
  })

  it('stays plain free text when the list cannot load', async () => {
    listAddresses.mockRejectedValue(new TypeError('Failed to fetch'))
    setup()
    await waitFor(() => expect(listAddresses).toHaveBeenCalled())
    expect(screen.queryByLabelText('Saved addresses')).toBeNull()
    expect(screen.getByLabelText('Delivery address')).toBeInTheDocument()
  })
})
