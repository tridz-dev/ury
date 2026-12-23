import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ModeSelector } from './ModeSelector'
import { MOCK_MODES } from './mockModes'

describe('ModeSelector', () => {
  it('home: Eat here -> At a table opens the scan step', async () => {
    const onProof = vi.fn()
    const onSelect = vi.fn()
    render(<ModeSelector modes={MOCK_MODES.home} onSelect={onSelect} onProof={onProof} />)
    await userEvent.click(screen.getByRole('button', { name: 'Eat here' }))
    await userEvent.click(screen.getByRole('button', { name: 'At a table' }))
    expect(screen.getByText('Scan the code on your table')).toBeInTheDocument()
    expect(onProof).toHaveBeenCalledWith(expect.objectContaining({ code: 'TABLE' }))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('kiosk in Arabic: one tap selects PICKUP with RTL', async () => {
    const onSelect = vi.fn()
    render(<ModeSelector modes={MOCK_MODES.kiosk} lang="ar" onSelect={onSelect} />)
    expect(screen.getByTestId('mode-selector')).toHaveAttribute('dir', 'rtl')
    await userEvent.click(screen.getByRole('button', { name: 'سفري' }))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ code: 'PICKUP' }), null)
  })

  it('table context selects TABLE without taps and resolves its step', () => {
    const onSelect = vi.fn()
    render(<ModeSelector modes={MOCK_MODES.table} onSelect={onSelect} />)
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ code: 'TABLE' }), { key: 'table.confirm' })
  })

  it('disabled delivery is shown with its reason', () => {
    render(<ModeSelector modes={MOCK_MODES.deliveryDisabled} onSelect={vi.fn()} />)
    expect(screen.getByRole('button', { name: /Delivery/ })).toBeDisabled()
    expect(screen.getByText(/Delivery is not available here/)).toBeInTheDocument()
  })
})
