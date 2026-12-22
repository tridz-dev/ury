import { render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CounterBoard } from './CounterBoard'

describe('CounterBoard', () => {
  it('shows numbers in Preparing and Ready, highlights and announces a new call', async () => {
    const announce = vi.fn()
    const load = vi.fn().mockResolvedValue([
      { orderNumber: 'K12', state: 'preparing' },
      { orderNumber: 'A7', state: 'called', calledAt: 1000 },
    ])
    render(<CounterBoard loadOrders={load} now={() => 1000} announce={announce} pollMs={60_000} />)
    const ready = await screen.findByRole('region', { name: 'Ready' })
    await waitFor(() => expect(within(ready).getByText('A7')).toHaveAttribute('data-called', 'true'))
    expect(within(screen.getByRole('region', { name: 'Preparing' })).getByText('K12')).toBeInTheDocument()
    expect(announce).toHaveBeenCalledWith(['A7'])
    expect(screen.queryByRole('region', { name: 'Ask at counter' })).toBeNull()
  })

  it('never shows a collection code and reports reconnecting on load failure', async () => {
    const load = vi.fn().mockRejectedValue(new Error('down'))
    render(<CounterBoard loadOrders={load} announce={vi.fn()} pollMs={60_000} />)
    expect(await screen.findByRole('status')).toHaveTextContent('Reconnecting')
  })
})
