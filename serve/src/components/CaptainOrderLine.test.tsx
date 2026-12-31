import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import CaptainOrderLine from './CaptainOrderLine'
import type { OrderDeltaLine } from '../hooks/useTableOrderContext'

vi.mock('@ury/core', () => ({
  formatCurrency: (n: number) => `₹${n}`,
}))

const newLine: OrderDeltaLine = {
  uniqueId: 'draft|1',
  id: 'ITEM-1',
  name: 'Soup',
  price: 120,
  baseQty: 0,
  curQty: 1,
  delta: 1,
  confirmedQty: 0,
}

const sentLine: OrderDeltaLine = {
  uniqueId: 'confirmed|1',
  id: 'ITEM-1',
  name: 'Soup',
  price: 120,
  baseQty: 2,
  curQty: 2,
  delta: 0,
  confirmedQty: 2,
}

describe('CaptainOrderLine remove control', () => {
  it('delta row renders the Remove button and calls onRemove', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(
      <CaptainOrderLine
        open
        onToggle={vi.fn()}
        line={{ ...newLine, baseQty: 2, curQty: 4, delta: 2, confirmedQty: 2 }}
        variant="delta"
        onIncrement={vi.fn()}
        onDecrement={vi.fn()}
        onRemove={onRemove}
      />
    )

    const trash = screen.getByRole('button', { name: 'Remove' })
    expect(trash).not.toBeDisabled()
    await user.click(trash)
    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('delta row keeps minus, plus and trash together', () => {
    render(
      <CaptainOrderLine
        open
        onToggle={vi.fn()}
        line={newLine}
        variant="delta"
        onIncrement={vi.fn()}
        onDecrement={vi.fn()}
        onRemove={vi.fn()}
      />
    )

    expect(screen.getByRole('button', { name: 'One less' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'One more' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
  })

  it('delta trash is disabled when the row is disabled', () => {
    render(
      <CaptainOrderLine open onToggle={vi.fn()} line={newLine} variant="delta" disabled onRemove={vi.fn()} />
    )

    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled()
  })

  it('delta row hides trash when no onRemove is passed', () => {
    render(<CaptainOrderLine open onToggle={vi.fn()} line={newLine} variant="delta" onIncrement={vi.fn()} />)

    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument()
  })

  it('confirmed row trash calls onRemove', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(
      <CaptainOrderLine
        open
        onToggle={vi.fn()}
        line={sentLine}
        variant="confirmed"
        onDecrement={vi.fn()}
        onIncrement={vi.fn()}
        onRemove={onRemove}
      />
    )

    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('reduction row never shows the trash control', () => {
    render(
      <CaptainOrderLine
        open
        onToggle={vi.fn()}
        line={{ ...sentLine, delta: -1, confirmedQty: 2, curQty: 1 }}
        variant="reduction"
        onRemove={vi.fn()}
        onRestore={vi.fn()}
      />
    )

    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
  })

  it('shows no controls until the line is opened, then calls onToggle on tap', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    render(<CaptainOrderLine open={false} onToggle={onToggle} line={newLine} variant="delta" onRemove={vi.fn()} />)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByTestId('line-controls')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Soup/ }))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('keeps the name, the amount and the controls in separate places', () => {
    render(
      <CaptainOrderLine open onToggle={vi.fn()} line={newLine} variant="delta" onIncrement={vi.fn()} onDecrement={vi.fn()} />
    )
    const controls = screen.getByTestId('line-controls')
    expect(controls).not.toContainElement(screen.getByText('Soup'))
    expect(controls).not.toContainElement(screen.getByText('₹120'))
    expect(controls.className).not.toMatch(/absolute/)
  })
})
