import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import OrderStatusScreen from './OrderStatusScreen'

describe('OrderStatusScreen account entry points', () => {
  const base = { status: null, isPickup: true, canAddMore: false, onAddMore: vi.fn(), tracking: { stage: null } }

  it('shows My orders and Saved addresses when given and calls them', async () => {
    const onMyOrders = vi.fn()
    const onSavedAddresses = vi.fn()
    render(<OrderStatusScreen {...base} onMyOrders={onMyOrders} onSavedAddresses={onSavedAddresses} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'My orders' }))
    await user.click(screen.getByRole('button', { name: 'Saved addresses' }))
    expect(onMyOrders).toHaveBeenCalled()
    expect(onSavedAddresses).toHaveBeenCalled()
  })

  it('shows neither by default', () => {
    render(<OrderStatusScreen {...base} />)
    expect(screen.queryByRole('button', { name: 'My orders' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Saved addresses' })).toBeNull()
  })
})
