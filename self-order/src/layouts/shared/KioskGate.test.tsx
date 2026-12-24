import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import KioskGate from './KioskGate'
import type { OrderingContext } from '../../lib/api'
import type { ModesResponse } from '../../modes/types'

const context = { session: 'S1', source: 'Device', layout: 'Landscape Kiosk' } as unknown as OrderingContext

const pickupOnly: ModesResponse = {
  context_filtered: true,
  location: 'IN_STORE',
  groups: [
    { code: 'DINING', label_key: 'g.dining', modes: [{ code: 'COUNTER', group: 'DINING', label_key: 'm', available: false, ui_step: null }] },
    { code: 'TAKEAWAY', label_key: 'g.take', modes: [{ code: 'PICKUP', group: 'TAKEAWAY', label_key: 'm', available: true, ui_step: null }] },
  ],
}

describe('KioskGate', () => {
  it('loads the session modes, binds the chosen mode and then shows the menu', async () => {
    const loadModes = vi.fn().mockResolvedValue(pickupOnly)
    const bindMode = vi.fn().mockResolvedValue({ order_type: 'Take Away' })
    const api = { requestOtp: vi.fn(), identify: vi.fn() }
    render(
      <KioskGate context={context} api={api} loadModes={loadModes} bindMode={bindMode}>
        <div>MENU</div>
      </KioskGate>,
    )
    expect(loadModes).toHaveBeenCalledWith({ session: 'S1' })
    await waitFor(() => expect(screen.queryByText('Starting up…')).not.toBeInTheDocument())
    expect(screen.queryByText('MENU')).not.toBeInTheDocument()

    // Only PICKUP is enabled: start goes straight to the member step; skip it.
    fireEvent.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    const skip = await screen.findByRole('button', { name: /skip|continue without|no thanks/i })
    fireEvent.click(skip)

    await waitFor(() => expect(bindMode).toHaveBeenCalledWith('S1', 'PICKUP', { location: 'IN_STORE', timing: 'ASAP' }))
    expect(await screen.findByText('MENU')).toBeInTheDocument()
  })

  it('has no member step unless the context names a lookup', async () => {
    const flow = (ctx: OrderingContext) => {
      const bindMode = vi.fn().mockResolvedValue({})
      const view = render(
        <KioskGate context={ctx} loadModes={vi.fn().mockResolvedValue(pickupOnly)} bindMode={bindMode}>
          <div>MENU</div>
        </KioskGate>,
      )
      return { bindMode, ...view }
    }
    const plain = flow(context)
    fireEvent.click(await screen.findByRole('button', { name: 'Tap to start your order' }))
    expect(await screen.findByText('MENU')).toBeInTheDocument()
    expect(plain.bindMode).toHaveBeenCalledTimes(1)
    plain.unmount()

    const member = { identify: 'member_app.identify', otp_request: 'member_app.send_code' }
    const provided = flow({ ...context, portal: { member } } as OrderingContext)
    fireEvent.click(await screen.findByRole('button', { name: 'Tap to start your order' }))
    expect(await screen.findByRole('button', { name: 'Use my phone number' })).toBeInTheDocument()
    expect(provided.bindMode).not.toHaveBeenCalled()
  })

  it('stays on the kiosk flow and shows the error when binding fails', async () => {
    const bindMode = vi.fn().mockRejectedValue(new Error('Mode not available'))
    render(
      <KioskGate context={context} api={{ requestOtp: vi.fn(), identify: vi.fn() }} loadModes={vi.fn().mockResolvedValue(pickupOnly)} bindMode={bindMode}>
        <div>MENU</div>
      </KioskGate>,
    )
    await waitFor(() => expect(screen.queryByText('Starting up…')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    fireEvent.click(await screen.findByRole('button', { name: /skip|continue without|no thanks/i }))
    expect(await screen.findByText('Mode not available')).toBeInTheDocument()
    expect(screen.queryByText('MENU')).not.toBeInTheDocument()
  })
})
