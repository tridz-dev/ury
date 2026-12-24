import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BranchPicker from './BranchPicker'

const getWebBranches = vi.fn()
vi.mock('../../lib/api', () => ({ getWebBranches: () => getWebBranches() }))

describe('BranchPicker', () => {
  beforeEach(() => getWebBranches.mockReset())

  it('lists branches and continues with the chosen branch and mode', async () => {
    getWebBranches.mockResolvedValue([
      { branch: 'North Branch', order_types: ['Take Away'] },
      { branch: 'South Branch', order_types: ['Take Away', 'Delivery'] },
    ])
    const onChoose = vi.fn()
    render(<BranchPicker onChoose={onChoose} />)
    await userEvent.click(await screen.findByRole('button', { name: 'South Branch' }))
    await userEvent.click(screen.getByRole('button', { name: /Delivery/ }))
    expect(onChoose).toHaveBeenCalledWith('South Branch', 'delivery')
  })

  it('offers only the order types a branch accepts, preselecting a single branch', async () => {
    getWebBranches.mockResolvedValue([{ branch: 'North Branch', order_types: ['Take Away'] }])
    const onChoose = vi.fn()
    render(<BranchPicker onChoose={onChoose} />)
    await userEvent.click(await screen.findByRole('button', { name: /Pickup/ }))
    expect(screen.queryByRole('button', { name: /Delivery/ })).toBeNull()
    expect(onChoose).toHaveBeenCalledWith('North Branch', 'takeaway')
  })

  it('says ordering is unavailable when no branch is open for it', async () => {
    getWebBranches.mockResolvedValue([])
    render(<BranchPicker onChoose={vi.fn()} />)
    expect(await screen.findByRole('status')).toHaveTextContent('not available')
  })
})
