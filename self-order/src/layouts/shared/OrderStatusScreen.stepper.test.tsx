import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import OrderStatusScreen from './OrderStatusScreen'

const base = { status: null, isPickup: true, canAddMore: false, onAddMore: vi.fn() }

describe('OrderStatusScreen stepper', () => {
  it('is absent without tracking (QR confirmation unchanged)', () => {
    render(<OrderStatusScreen {...base} />)
    expect(screen.queryByLabelText('Order progress')).toBeNull()
    expect(screen.queryByTestId('points-note')).toBeNull()
  })

  it('marks reached stages done and the current one', () => {
    render(<OrderStatusScreen {...base} tracking={{ stage: 'preparing' }} />)
    const state = (stage: string) =>
      document.querySelector(`[data-stage="${stage}"]`)!.getAttribute('data-state')
    expect(state('received')).toBe('done')
    expect(state('preparing')).toBe('current')
    expect(state('ready')).toBe('todo')
    expect([...document.querySelectorAll('[data-stage]')].map((el) => el.getAttribute('data-stage'))).toEqual([
      'received', 'preparing', 'ready',
    ])
    expect(document.querySelector('[aria-current="step"]')).toHaveTextContent('Preparing')
  })

  it('says so when the order had arrived although its reply was lost', () => {
    const { rerender } = render(<OrderStatusScreen {...base} />)
    expect(screen.queryByTestId('received-notice')).toBeNull()
    rerender(<OrderStatusScreen {...base} receivedNotice="received" />)
    expect(screen.getByTestId('received-notice')).toHaveTextContent('was not sent again.')
    expect(screen.getByTestId('received-notice')).not.toHaveTextContent('cart')
    rerender(<OrderStatusScreen {...base} receivedNotice="cart-kept" />)
    expect(screen.getByTestId('received-notice')).toHaveTextContent('still in your cart')
  })

  it('ticks every step once the bill is closed', () => {
    render(<OrderStatusScreen {...base} tracking={{ stage: 'paid' }} />)
    const states = [...document.querySelectorAll('[data-stage]')].map((el) => el.getAttribute('data-state'))
    expect(states).toEqual(['done', 'done', 'done'])
  })

  it('shows no current stage before the order is read back', () => {
    render(<OrderStatusScreen {...base} tracking={{ stage: null }} />)
    expect(document.querySelector('[aria-current="step"]')).toBeNull()
  })

  it('shows the points placeholder and a refresh error', () => {
    render(<OrderStatusScreen {...base} tracking={{ stage: 'received', error: 'Connection problem.' }} />)
    expect(screen.getByTestId('points-note')).toHaveTextContent('Points are added when your order is completed.')
    expect(screen.getByRole('status')).toHaveTextContent('Connection problem.')
  })

  it('shows the server total and fee, and an order again action', async () => {
    const onNewOrder = vi.fn()
    const order = {
      invoice: 'POS-1', items: [{ item_code: 'T', item_name: 'Tea', qty: 1, comment: null, rate: 10, amount: 10 }],
      grand_total: 15, billed: false, charges_total: 5, min_total: 30,
    }
    render(<OrderStatusScreen {...base} tracking={{ stage: 'received' }} order={order} orderType="Delivery" onNewOrder={onNewOrder} />)
    expect(screen.getByText('Delivery fee').nextSibling).toHaveTextContent('5')
    expect(screen.getByTestId('status-min')).toHaveTextContent('30')
    expect(screen.getByText('Total').nextSibling).toHaveTextContent('15')
    await userEvent.click(screen.getByRole('button', { name: 'Order again' }))
    expect(onNewOrder).toHaveBeenCalled()
  })

  it('offers add more items when allowed', async () => {
    const onAddMore = vi.fn()
    render(<OrderStatusScreen {...base} canAddMore onAddMore={onAddMore} tracking={{ stage: 'ready' }} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add more items' }))
    expect(onAddMore).toHaveBeenCalled()
  })

  it('does not show the minimum order on a pickup order', () => {
    const order = {
      invoice: 'POS-2', items: [{ item_code: 'T', item_name: 'Tea', qty: 1, comment: null, rate: 10, amount: 10 }],
      grand_total: 10, billed: false, charges_total: 0, min_total: 30,
    }
    render(<OrderStatusScreen {...base} tracking={{ stage: 'received' }} order={order} orderType="Take Away" />)
    expect(screen.queryByTestId('status-min')).toBeNull()
  })

  it('shows a cancelled order as cancelled, without the stepper or add more', () => {
    render(<OrderStatusScreen {...base} canAddMore tracking={{ stage: 'cancelled' }} />)
    expect(screen.getByTestId('status-heading')).toHaveTextContent('Order cancelled')
    expect(screen.getByTestId('status-cancelled')).toHaveTextContent('Cancelled')
    expect(screen.queryByText('Order confirmed')).toBeNull()
    expect(screen.queryByLabelText('Order progress')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add more items' })).toBeNull()
  })
})
