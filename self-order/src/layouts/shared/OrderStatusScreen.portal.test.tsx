import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import OrderStatusScreen from './OrderStatusScreen'

const order = {
  invoice: 'ACC-SINV-2026-00007',
  order_type: 'Delivery',
  pickup_code: null,
  items: [{ item_code: 'A', item_name: 'Falafel', qty: 2, comment: null, rate: 10, amount: 20 }],
  grand_total: 25,
  billed: false,
  charges_total: 5,
}

describe('OrderStatusScreen portal after a full page load', () => {
  it('shows items, order code, type and currency', () => {
    render(
      <OrderStatusScreen
        status={null}
        isPickup={false}
        canAddMore={false}
        onAddMore={vi.fn()}
        tracking={{ stage: 'received' as never }}
        order={order}
        currency="AED"
        orderType="Delivery"
      />,
    )
    expect(screen.getByTestId('status-items')).toHaveTextContent('2 x Falafel')
    expect(screen.getByTestId('order-code')).toHaveTextContent('ACC-SINV-2026-00007')
    expect(screen.getByTestId('status-type')).toHaveTextContent('Delivery')
    expect(screen.getByText(/25 AED/)).toBeInTheDocument()
  })
})
