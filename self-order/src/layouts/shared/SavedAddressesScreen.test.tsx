import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const listAddresses = vi.fn()
const saveAddress = vi.fn()
const deleteAddress = vi.fn()
vi.mock('../../lib/account', () => ({
  listAddresses: (...a: unknown[]) => listAddresses(...a),
  saveAddress: (...a: unknown[]) => saveAddress(...a),
  deleteAddress: (...a: unknown[]) => deleteAddress(...a),
}))
vi.mock('@ury/core', () => ({
  call: { post: vi.fn() },
  parseFrappeError: (e: unknown, f = '') => (e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : f),
}))

import SavedAddressesScreen from './SavedAddressesScreen'

const otp = {
  enabled: true, request: 'r', verify: 'v',
  account: { addresses: 'l', save_address: 's', delete_address: 'd' },
}
const verified = { phone: '+971550000001', token: 'TOK' }
const home = { name: 'A1', address_label: 'Home', area: 'Marina Walk', address: 'Tower 1', is_default: 1 }
const work = { name: 'A2', address_label: 'Work', area: 'Marina Heights', address: 'Tower 2', is_default: 0 }

function setup(extra: Record<string, unknown> = {}) {
  const onExpired = vi.fn()
  render(
    <SavedAddressesScreen
      otp={otp}
      verified={verified}
      areas={[{ name: 'Marina Walk', fee: 8 }, { name: 'Marina Heights', fee: 12 }]}
      onExpired={onExpired}
      {...(extra as object)}
    />,
  )
  return { onExpired, user: userEvent.setup() }
}

describe('SavedAddressesScreen', () => {
  beforeEach(() => {
    listAddresses.mockReset().mockResolvedValue({ addresses: [home, work] })
    saveAddress.mockReset()
    deleteAddress.mockReset()
  })

  it('lists addresses and marks the default', async () => {
    setup()
    const rows = await screen.findAllByTestId('address-row')
    expect(listAddresses).toHaveBeenCalledWith(otp, '+971550000001', 'TOK')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByTestId('address-default')).toBeInTheDocument()
    expect(within(rows[1]).queryByTestId('address-default')).toBeNull()
    expect(within(rows[0]).queryByRole('button', { name: 'Make default' })).toBeNull()
  })

  it('shows an empty state and adds a first address', async () => {
    listAddresses.mockResolvedValue({ addresses: [] })
    saveAddress.mockResolvedValue({ addresses: [home] })
    const { user } = setup()
    expect(await screen.findByTestId('addresses-empty')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add an address' }))
    await user.click(screen.getByRole('button', { name: 'Save address' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the address')
    await user.type(screen.getByLabelText('Address'), 'Tower 1')
    await user.click(screen.getByRole('button', { name: 'Save address' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the area')
    await user.selectOptions(screen.getByLabelText('Area'), 'Marina Walk')
    await user.type(screen.getByLabelText(/Label/), 'Home')
    await user.click(screen.getByLabelText('Use as my default address'))
    await user.click(screen.getByRole('button', { name: 'Save address' }))
    await waitFor(() =>
      expect(saveAddress).toHaveBeenCalledWith(otp, '+971550000001', 'TOK', {
        address: 'Tower 1', address_label: 'Home', area: 'Marina Walk', is_default: 1,
      }),
    )
    expect(await screen.findAllByTestId('address-row')).toHaveLength(1)
    expect(screen.queryByRole('form', { name: 'New address' })).toBeNull()
  })

  it('sets a default through the save endpoint using the stored name', async () => {
    saveAddress.mockResolvedValue({ addresses: [{ ...home, is_default: 0 }, { ...work, is_default: 1 }] })
    const { user } = setup()
    const rows = await screen.findAllByTestId('address-row')
    await user.click(within(rows[1]).getByRole('button', { name: 'Make default' }))
    await waitFor(() =>
      expect(saveAddress).toHaveBeenCalledWith(otp, '+971550000001', 'TOK', expect.objectContaining({ name: 'A2', address: 'Tower 2', is_default: 1 })),
    )
    await waitFor(() => expect(within(screen.getAllByTestId('address-row')[1]).getByTestId('address-default')).toBeInTheDocument())
  })

  it('deletes after an in-page confirm', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    deleteAddress.mockResolvedValue({ addresses: [home] })
    const { user } = setup()
    const rows = await screen.findAllByTestId('address-row')
    await user.click(within(rows[1]).getByRole('button', { name: 'Delete' }))
    expect(deleteAddress).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Yes, delete' }))
    await waitFor(() => expect(deleteAddress).toHaveBeenCalledWith(otp, '+971550000001', 'TOK', 'A2'))
    await waitFor(() => expect(screen.getAllByTestId('address-row')).toHaveLength(1))
    expect(confirm).not.toHaveBeenCalled()
  })

  it('stops offering Add at the limit of five', async () => {
    listAddresses.mockResolvedValue({ addresses: [1, 2, 3, 4, 5].map((n) => ({ ...work, name: `A${n}` })) })
    setup()
    expect(await screen.findByTestId('addresses-full')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add an address' })).toBeNull()
  })

  it('reports an expired token and generic failures', async () => {
    saveAddress.mockRejectedValue({ httpStatus: 500, message: 'Traceback secret' })
    const { user } = setup()
    const rows = await screen.findAllByTestId('address-row')
    await user.click(within(rows[1]).getByRole('button', { name: 'Make default' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
    expect(screen.queryByText(/secret/)).toBeNull()
  })

  it('asks to verify again on a refused token', async () => {
    listAddresses.mockRejectedValue({ httpStatus: 403, message: 'Please verify your mobile number first.' })
    const { onExpired } = setup()
    await waitFor(() => expect(onExpired).toHaveBeenCalled())
  })

  it('shows a retry when the list cannot load', async () => {
    listAddresses.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { user } = setup()
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection problem')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findAllByTestId('address-row')).toHaveLength(2)
  })
})
