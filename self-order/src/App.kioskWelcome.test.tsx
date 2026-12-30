import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderingContext } from './lib/api'

const call = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@ury/core', () => ({ call, parseFrappeError: (e: unknown) => String(e) }))
vi.mock('./layouts/PortraitKioskLayout', () => ({
  default: ({ initialContext }: { initialContext?: OrderingContext }) => <p data-testid="menu">{initialContext?.session}</p>,
}))

import App from './App'

/** The real welcome steps; the server ends sessions and can be out of reach. */
function server() {
  const state = { opened: 0, ended: [] as string[], refusal: null as Error | null, offline: false, bound: [] as string[] }
  const send = async (method: string, args: Record<string, string>) => {
    if (state.offline) throw new TypeError('Failed to fetch')
    if (method.endsWith('get_ordering_context')) {
      return { message: { session: `S${++state.opened}`, source: 'Kiosk', layout: 'Portrait Kiosk', branch: 'B', company: 'C', table: null, capabilities: {} } }
    }
    if (method.endsWith('get_service_modes')) {
      return { message: { groups: [{ code: 'TAKEAWAY', modes: [{ code: 'PICKUP', group: 'TAKEAWAY', available: true }] }] } }
    }
    if (method.endsWith('set_session_service_mode')) {
      if (state.ended.includes(args.session)) throw Object.assign(new Error('Ordering session expired.'), { httpStatus: 403 })
      if (state.refusal) throw state.refusal
      state.bound.push(`${args.session} ${args.service_mode}`)
      return { message: { order_type: 'Take Away' } }
    }
    throw new Error(`unexpected call ${method}`)
  }
  call.get.mockReset().mockImplementation(send)
  call.post.mockReset().mockImplementation(send)
  return state
}

const start = 'Tap to start your order'

describe('a kiosk left on its welcome screen until the session has ended', () => {
  beforeEach(() => {
    sessionStorage.clear()
    localStorage.setItem('ury_device_id', 'D')
    localStorage.setItem('ury_device_credential', 'C')
  })

  it('opens a new session on the first tap and goes on with the choice made', async () => {
    const user = userEvent.setup()
    const state = server()
    render(<App />)
    const button = await screen.findByRole('button', { name: start })
    state.ended.push('S1')
    await user.click(button)
    expect(await screen.findByTestId('menu')).toHaveTextContent('S2')
    expect(state.bound).toEqual(['S2 PICKUP'])
    expect(state.opened).toBe(2)
  })

  it('says so without a connection, and starts on a later tap', async () => {
    const user = userEvent.setup()
    const state = server()
    render(<App />)
    const button = await screen.findByRole('button', { name: start })
    state.ended.push('S1')
    state.offline = true
    await user.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch')
    state.offline = false
    await user.click(screen.getByRole('button', { name: start }))
    expect(await screen.findByTestId('menu')).toHaveTextContent('S2')
  })

  it('opens no new session when only the mode is refused', async () => {
    const user = userEvent.setup()
    const state = server()
    state.refusal = Object.assign(new Error('Mode not available'), { httpStatus: 417 })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: start }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Mode not available')
    await waitFor(() => expect(state.opened).toBe(1))
  })
})
