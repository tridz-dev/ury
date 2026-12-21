import type { ComponentProps } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const listMyOrders = vi.fn()
const cancelMyOrder = vi.fn()
const reorderPayload = vi.fn()
vi.mock('../../lib/account', () => ({
  listMyOrders: (...a: unknown[]) => listMyOrders(...a),
  cancelMyOrder: (...a: unknown[]) => cancelMyOrder(...a),
  reorderPayload: (...a: unknown[]) => reorderPayload(...a),
}))
vi.mock('@ury/core', () => ({
  call: { post: vi.fn() },
  parseFrappeError: (e: unknown, f = '') => (e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : f),
}))

import MyOrdersScreen from './MyOrdersScreen'

const otp = {
  enabled: true, request: 'r', verify: 'v',
  account: { orders: 'o', reorder: 'ro', cancel: 'c' },
}
const verified = { phone: '+971550000001', token: 'TOK' }
const orders = [
  { order: 'SC-1', placed_at: '2026-12-21 14:03:11.5', status: 'received', status_label: 'Received', order_type: 'Take Away', total: 42, currency: 'AED', points_earned: null, can_cancel: true },
  { order: 'SC-2', placed_at: '2026-12-20 10:00:00', status: 'completed', status_label: 'Completed', order_type: 'Delivery', total: 58, currency: 'AED', points_earned: 58, can_cancel: false },
]

function setup(extra: Record<string, unknown> = {}) {
  const props = {
    otp, verified, currency: 'AED',
    onExpired: vi.fn(),
    onReorder: vi.fn(() => ({ cart: {}, added: 2, unavailable: ['Soup'] })),
    onViewCart: vi.fn(),
    ...extra,
  }
  render(<MyOrdersScreen {...(props as unknown as ComponentProps<typeof MyOrdersScreen>)} />)
  return { props, user: userEvent.setup() }
}

describe('MyOrdersScreen', () => {
  beforeEach(() => {
    listMyOrders.mockReset().mockResolvedValue({ orders })
    cancelMyOrder.mockReset().mockResolvedValue({ cancelled: true })
    reorderPayload.mockReset().mockResolvedValue({ order: 'SC-2', items: [], unavailable: ['Soup'] })
  })

  it('lists orders with status, total and points, sending the token', async () => {
    setup()
    const rows = await screen.findAllByTestId('order-row')
    expect(rows).toHaveLength(2)
    expect(listMyOrders).toHaveBeenCalledWith(otp, '+971550000001', 'TOK')
    expect(within(rows[0]).getByTestId('order-status')).toHaveTextContent('Received')
    expect(within(rows[0]).getByTestId('order-total')).toHaveTextContent('42 AED')
    expect(within(rows[0]).queryByTestId('order-points')).toBeNull()
    expect(within(rows[1]).getByTestId('order-points')).toHaveTextContent('+58 points')
  })

  it('offers cancel only where the server says can_cancel', async () => {
    setup()
    const rows = await screen.findAllByTestId('order-row')
    expect(within(rows[0]).getByRole('button', { name: 'Cancel order' })).toBeInTheDocument()
    expect(within(rows[1]).queryByRole('button', { name: 'Cancel order' })).toBeNull()
  })

  it('shows an empty state', async () => {
    listMyOrders.mockResolvedValue({ orders: [] })
    setup()
    expect(await screen.findByTestId('orders-empty')).toBeInTheDocument()
  })

  it('confirms in the page, never with window.confirm, then cancels and refreshes', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Cancel order' }))
    expect(cancelMyOrder).not.toHaveBeenCalled()
    expect(screen.getByTestId('cancel-confirm')).toHaveTextContent('Cancel this order?')
    listMyOrders.mockResolvedValue({ orders: [{ ...orders[0], status: 'cancelled', status_label: 'Cancelled', can_cancel: false }, orders[1]] })
    await user.click(screen.getByRole('button', { name: 'Yes, cancel order' }))
    await waitFor(() => expect(cancelMyOrder).toHaveBeenCalledWith(otp, '+971550000001', 'TOK', 'SC-1'))
    await waitFor(() => expect(screen.getAllByTestId('order-status')[0]).toHaveTextContent('Cancelled'))
    expect(screen.getByTestId('order-notice')).toHaveTextContent('has been cancelled')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('keeps the order when the confirm is dismissed', async () => {
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Cancel order' }))
    await user.click(screen.getByRole('button', { name: 'Keep order' }))
    expect(cancelMyOrder).not.toHaveBeenCalled()
    expect(screen.queryByTestId('cancel-confirm')).toBeNull()
  })

  it('explains a refused cancel with generic text and reloads', async () => {
    cancelMyOrder.mockRejectedValue({ httpStatus: 417, message: 'internal kitchen detail' })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Cancel order' }))
    await user.click(screen.getByRole('button', { name: 'Yes, cancel order' }))
    const note = await screen.findByTestId('order-notice')
    expect(note).toHaveTextContent('can no longer be cancelled online')
    expect(note).not.toHaveTextContent('internal')
    expect(listMyOrders).toHaveBeenCalledTimes(2)
  })

  it('reorders: hands the payload to the cart and reports unavailable items', async () => {
    const { user, props } = setup()
    const rows = await screen.findAllByTestId('order-row')
    await user.click(within(rows[1]).getByRole('button', { name: 'Reorder' }))
    await waitFor(() => expect(reorderPayload).toHaveBeenCalledWith(otp, '+971550000001', 'TOK', 'SC-2'))
    expect(props.onReorder).toHaveBeenCalled()
    expect(await screen.findByText('Added 2 items to your cart.')).toBeInTheDocument()
    expect(screen.getByTestId('reorder-unavailable')).toHaveTextContent('Soup')
    await user.click(screen.getByRole('button', { name: 'View cart' }))
    expect(props.onViewCart).toHaveBeenCalled()
  })

  it('says so when nothing from the order can be reordered', async () => {
    const { user } = setup({ onReorder: vi.fn(() => ({ cart: {}, added: 0, unavailable: ['Soup', 'Naan'] })) })
    const rows = await screen.findAllByTestId('order-row')
    await user.click(within(rows[1]).getByRole('button', { name: 'Reorder' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('None of the items')
    expect(screen.getByTestId('reorder-unavailable')).toHaveTextContent('Soup, Naan')
    expect(screen.queryByRole('button', { name: 'View cart' })).toBeNull()
  })

  it('asks to verify again when the token is refused', async () => {
    listMyOrders.mockRejectedValue({ httpStatus: 403, message: 'Please verify your mobile number first.' })
    const { props } = setup()
    await waitFor(() => expect(props.onExpired).toHaveBeenCalled())
  })

  it('shows generic text and a retry when offline or failing', async () => {
    listMyOrders.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { user } = setup()
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection problem')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect((await screen.findAllByTestId('order-row')).length).toBe(2)
  })

  it('hides the actions the server did not name', async () => {
    setup({ otp: { ...otp, account: { orders: 'o' } } })
    await screen.findAllByTestId('order-row')
    expect(screen.queryByRole('button', { name: 'Reorder' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull()
  })
})
