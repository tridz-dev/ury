import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  listOpenServiceRequests: vi.fn(),
  acknowledgeServiceRequest: vi.fn(),
  resolveServiceRequest: vi.fn(),
}))
vi.mock('../lib/service-request-api', () => api)

import { ServiceRequestsButton, ServiceRequestsProvider } from './ServiceRequests'

const request = {
  name: 'SR-1',
  request_type: 'Bill',
  table: 'T4',
  status: 'Open',
  requested_at: '2026-01-01 10:00:00',
}

const renderIt = () =>
  render(
    <ServiceRequestsProvider branch="Main">
      <ServiceRequestsButton />
    </ServiceRequestsProvider>
  )

describe('guest requests', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.listOpenServiceRequests.mockResolvedValue([request])
  })

  it('shows the count in the header and saves Seen and Done', async () => {
    const user = userEvent.setup()
    renderIt()
    await user.click(await screen.findByRole('button', { name: 'Guest requests, 1 open' }))
    expect(screen.getByText('Table T4 · Bill')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Seen' }))
    expect(api.acknowledgeServiceRequest).toHaveBeenCalledWith('SR-1')
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(api.resolveServiceRequest).toHaveBeenCalledWith('SR-1')
  })

  it('says in the list when saving failed', async () => {
    const user = userEvent.setup()
    api.resolveServiceRequest.mockRejectedValue(new Error('offline'))
    renderIt()
    await user.click(await screen.findByRole('button', { name: 'Guest requests, 1 open' }))
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not save. Try again.')
    expect(screen.getByText('Table T4 · Bill')).toBeInTheDocument()
  })
})
