import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import RegistryModeSelector from './RegistryModeSelector'
import type { ModesResponse } from '../../modes/types'

const modes: ModesResponse = {
  context_filtered: false,
  location: null,
  groups: [
    { code: 'DINING', label_key: 'group.dining', modes: [{ code: 'COUNTER', group: 'DINING', label_key: 'mode.COUNTER', available: true, ui_step: 'counter.number' }] },
    {
      code: 'TAKEAWAY',
      label_key: 'group.takeaway',
      modes: [
        { code: 'PICKUP', group: 'TAKEAWAY', label_key: 'mode.PICKUP', available: true, ui_step: 'pickup.time' },
        { code: 'DELIVERY', group: 'TAKEAWAY', label_key: 'mode.DELIVERY', available: true, ui_step: 'delivery.address', required_fields: ['address'] },
      ],
    },
  ],
}

describe('RegistryModeSelector', () => {
  it('GET modes -> Take away -> Delivery chooses the delivery portal with the registry entry', async () => {
    const load = vi.fn().mockResolvedValue(modes)
    const onChoose = vi.fn()
    render(<RegistryModeSelector branch="BR-1" onChoose={onChoose} load={load} />)
    expect(load).toHaveBeenCalledWith({ branch: 'BR-1' })
    fireEvent.click(await screen.findByText('Take away'))
    fireEvent.click(screen.getByText('Delivery'))
    expect(onChoose).toHaveBeenCalledWith('delivery', expect.objectContaining({ code: 'DELIVERY' }))
  })

  it('Pickup maps to the takeaway portal', async () => {
    const onChoose = vi.fn()
    render(<RegistryModeSelector branch="BR-1" onChoose={onChoose} load={vi.fn().mockResolvedValue(modes)} />)
    fireEvent.click(await screen.findByText('Take away'))
    fireEvent.click(screen.getByText('Pickup'))
    expect(onChoose).toHaveBeenCalledWith('takeaway', expect.objectContaining({ code: 'PICKUP' }))
  })

  it('falls back to the fixed chooser when the registry cannot be read', async () => {
    const onChoose = vi.fn()
    render(<RegistryModeSelector branch="BR-1" onChoose={onChoose} load={vi.fn().mockRejectedValue(new Error('x'))} />)
    fireEvent.click(await screen.findByText('Pickup'))
    expect(onChoose).toHaveBeenCalledWith('takeaway', null)
  })
})
