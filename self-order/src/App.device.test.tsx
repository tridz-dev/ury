import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderingContext } from './lib/api'

const call = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@ury/core', () => ({ call, parseFrappeError: (e: unknown) => String(e) }))
vi.mock('./lib/availability', () => ({ getItemAvailability: async () => ({ sellable: true }), getAvailabilityMessage: () => '' }))
vi.mock('./layouts/shared/KioskGate', () => ({
  default: function Gate({ children }: { children: ReactNode }) {
    const [started, setStarted] = useState(false)
    return started ? children : <button onClick={() => setStarted(true)}>Welcome</button>
  },
}))

/** A kiosk or tablet screen reduced to the session hook every real one uses. */
let lateReset: () => void
vi.mock('./layouts/PortraitKioskLayout', () => ({ default: Screen }))
vi.mock('./layouts/TabletLayout', () => ({ default: Screen }))
function Screen({ initialContext }: { initialContext?: OrderingContext }) {
  const s = useOrderingSession(initialContext)
  const [first] = useState(() => s.resetSession)
  lateReset ??= first
  if (s.loading) return <p>Loading</p>
  return (
    <div>
      <p data-testid="session">{s.context?.session}</p>
      <p data-testid="order">{s.order?.items.map((i) => i.item_name).join(',')}</p>
      <p data-testid="cart">{s.cartCount}</p>
      <p data-testid="screen">{s.screen}</p>
      <p data-testid="error">{s.error}</p>
      <button onClick={() => s.addToCart(s.menu[0])}>Add</button>
      <button onClick={() => s.submitCart()}>Send</button>
      <button onClick={() => s.payOnline()}>Pay</button>
      <button onClick={() => s.resetSession()}>New Order</button>
      <button onClick={() => s.resetSession({ idle: true })}>Idle</button>
    </div>
  )
}

import App from './App'
import { LOOKUP_TIMEOUT_MS, useOrderingSession } from './hooks/useOrderingSession'

/** The server: one order per session. `lost`: the order arrives, its reply does not. `cut`: neither. */
function server(source: string, layout: string) {
  const state = { opened: 0, offline: false, lost: false, cut: false, silent: false, payment: 'Requested', closed: [] as string[], expired: [] as string[], orders: {} as Record<string, { key: string; items: string[] }> }
  const reply = (session: string) => {
    const order = state.orders[session]
    return {
      invoice: order ? `INV-${session}` : null,
      items: (order?.items ?? []).map((item) => ({ item_code: item, item_name: item, qty: 1, rate: 1, amount: 1 })),
      grand_total: 1,
      billed: false,
    }
  }
  async function handle(method: string, args: Record<string, string>) {
    if (method.endsWith('add_customer_items') && state.cut) state.offline = true
    if (state.offline) throw new TypeError('Failed to fetch')
    const name = method.split('.').pop()
    if (name === 'get_ordering_context') {
      return { session: `S${++state.opened}`, source, layout, branch: 'B', company: 'C', table: null, capabilities: {} }
    }
    if (state.expired.includes(args.session)) {
      if (!args.idempotency_key || name === 'add_customer_items') throw Object.assign(new Error('expired'), { httpStatus: 403, error_code: 'SESSION_EXPIRED' })
    }
    if (name === 'get_customer_menu') return { items: [{ item: 'TEA', item_name: 'TEA', rate: 1, disabled: 0 }] }
    if (name === 'create_payment_request') return { payment_request: 'PR', payment_url: null }
    if (name === 'get_payment_status') return { status: state.payment, settled: state.payment === 'Paid' }
    if (name === 'get_order_status') return { session_status: 'Active', invoice: null }
    if (name === 'get_customer_order') {
      if (state.silent && args.close_if_missing) return new Promise<never>(() => {})
      if (state.closed.includes(args.session)) throw Object.assign(new Error('closed'), { httpStatus: 403 })
      const found = args.idempotency_key && state.orders[args.session]?.key === args.idempotency_key
      if (args.close_if_missing && !found) state.closed.push(args.session)
      return { ...reply(args.session), ...(args.idempotency_key ? { received: found ? 'same' : null } : {}) }
    }
    if (name === 'add_customer_items') {
      const items = (JSON.parse(args.items) as { item: string }[]).map((i) => i.item)
      state.orders[args.session] = { key: args.idempotency_key, items: [...(state.orders[args.session]?.items ?? []), ...items] }
      if (state.lost) {
        state.offline = true
        throw new TypeError('Failed to fetch')
      }
      return reply(args.session)
    }
    throw new Error(`unexpected call ${method}`)
  }
  const send = async (method: string, args: Record<string, string>) => ({ message: await handle(method, args) })
  call.get.mockReset().mockImplementation(send)
  call.post.mockReset().mockImplementation(send)
  return state
}

const text = (id: string) => screen.getByTestId(id).textContent
const ready = () => screen.findByTestId('session')

describe.each([
  ['Kiosk', 'Portrait Kiosk'],
  ['Table Tablet', 'Tablet'],
])('one guest after another on a %s', (source, layout) => {
  const user = userEvent.setup()
  const press = (name: string) => user.click(screen.getByRole('button', { name }))
  const welcome = async () => {
    if (source === 'Kiosk') await user.click(await screen.findByRole('button', { name: 'Welcome' }))
    await ready()
  }

  beforeEach(() => {
    sessionStorage.clear()
    localStorage.setItem('ury_device_id', 'D')
    localStorage.setItem('ury_device_credential', 'C')
    lateReset = undefined as never
  })

  it('the next guest gets a session, an order and a welcome of their own', async () => {
    const state = server(source, layout)
    render(<App />)
    await welcome()
    await press('Add')
    await press('Send')
    await waitFor(() => expect(text('order')).toBe('TEA'))
    await press('Add') // left in the cart

    await press('New Order')
    await welcome()
    expect([text('session'), text('order'), text('cart')]).toEqual(['S2', '', '0'])
    await press('Add')
    await press('Send')
    await waitFor(() => expect(text('order')).toBe('TEA'))
    expect(state.orders.S1.items).toEqual(['TEA'])
    expect(state.orders.S2.items).toEqual(['TEA'])

    // An idle timer the first guest left running changes nothing for the second.
    act(() => lateReset())
    expect(text('session')).toBe('S2')
    expect(state.opened).toBe(2)
  })

  it('a reload with a lost reply finds the order; after New Order it is gone', async () => {
    const state = server(source, layout)
    const page = render(<App />)
    await welcome()
    await press('Add')
    state.lost = true
    await press('Send')
    await waitFor(() => expect(text('error')).toBeTruthy())
    page.unmount()

    state.offline = state.lost = false
    render(<App />)
    await ready() // no welcome steps: the order is shown first
    await waitFor(() => expect(text('screen')).toBe('status'))
    expect([text('session'), text('order')]).toEqual(['S1', 'TEA'])

    await press('New Order')
    await welcome()
    expect([text('session'), text('order'), text('screen')]).toEqual(['S2', '', 'menu'])
  })

  /** A send with no reply, after which the connection is back. */
  const sendUnanswered = async (state: ReturnType<typeof server>, how: 'lost' | 'cut') => {
    render(<App />)
    await welcome()
    await press('Add')
    state[how] = true
    await press('Send')
    await waitFor(() => expect(text('error')).toBeTruthy())
    state.offline = state.lost = state.cut = false
  }

  it('New Order closes the session of an order that never arrived, so it cannot arrive later', async () => {
    const state = server(source, layout)
    await sendUnanswered(state, 'cut')
    await press('New Order')
    await welcome()
    expect(text('session')).toBe('S2')
    expect(state.closed).toEqual(['S1'])
  })

  it('New Order shows an order that did arrive, instead of letting it be placed again', async () => {
    const state = server(source, layout)
    await sendUnanswered(state, 'lost')
    await press('New Order')
    await waitFor(() => expect(text('screen')).toBe('status'))
    expect([text('session'), text('order'), text('cart')]).toEqual(['S1', 'TEA', '0'])
    expect(state.opened).toBe(1)

    await press('New Order')
    await welcome()
    expect([text('session'), text('order')]).toEqual(['S2', ''])
  })

  it('a session that expired under an active guest is replaced without losing the cart', async () => {
    const state = server(source, layout)
    render(<App />)
    await welcome()
    await press('Add')
    state.expired.push('S1')
    await press('Send')
    await waitFor(() => expect(text('error')).toMatch(/tap again to send/))
    expect([text('session'), text('cart')]).toEqual(['S2', '1'])
    await press('Send')
    await waitFor(() => expect(text('order')).toBe('TEA'))
    expect(Object.keys(state.orders)).toEqual(['S2'])

    await press('New Order')
    await welcome()
    expect([text('session'), text('order'), text('cart')]).toEqual(['S3', '', '0'])
  })

  it('the idle timeout never shows it: the guest has left', async () => {
    const state = server(source, layout)
    await sendUnanswered(state, 'lost')
    await press('Idle')
    await welcome()
    expect([text('session'), text('order'), text('screen')]).toEqual(['S2', '', 'menu'])
  })

  it('the idle timeout keeps an order nobody can tell the fate of, and clears it once the server answers', async () => {
    const state = server(source, layout)
    await sendUnanswered(state, 'cut')
    state.offline = true
    await press('Idle')
    await waitFor(() => expect(text('session')).toBe('S1'))
    expect(text('cart')).toBe('1')
    expect(state.opened).toBe(1)
    state.offline = false
    await press('Idle')
    await welcome()
    expect(text('session')).toBe('S2')
    expect(state.closed).toEqual(['S1'])
  })

  it('the idle timeout waits for a payment that is still open', async () => {
    const state = server(source, layout)
    render(<App />)
    await welcome()
    await press('Add')
    await press('Send')
    await waitFor(() => expect(text('order')).toBe('TEA'))
    await press('Pay')
    await press('Idle')
    await waitFor(() => expect(text('session')).toBe('S1'))
    expect(state.opened).toBe(1)
    state.payment = 'Paid'
    await press('Idle')
    await welcome()
    expect(text('session')).toBe('S2')
  })

  it('the idle timeout clears an unfinished payment once the session has ended on the server', async () => {
    const state = server(source, layout)
    render(<App />)
    await welcome()
    await press('Add')
    await press('Send')
    await waitFor(() => expect(text('order')).toBe('TEA'))
    await press('Pay')
    call.get.mockClear()
    call.post.mockClear()
    await press('Idle')
    await waitFor(() => expect(text('session')).toBe('S1'))
    // Only the request that does not extend the session, or it would never end.
    expect([...call.get.mock.calls, ...call.post.mock.calls].map(([m]) => m.split('.').pop())).toEqual(['get_payment_status'])
    state.expired.push('S1')
    await press('Idle')
    await welcome()
    expect(text('session')).toBe('S2')
  })

  it('New Order goes on when the look-up gets no answer at all', async () => {
    const state = server(source, layout)
    await sendUnanswered(state, 'cut')
    state.silent = true
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'New Order' }))
      await act(() => vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS))
    } finally {
      vi.useRealTimers()
    }
    await welcome()
    expect(text('session')).toBe('S2')
  })

  it('New Order without an answer to the last order does not show it to the next guest', async () => {
    const state = server(source, layout)
    render(<App />)
    await welcome()
    await press('Add')
    state.lost = true
    await press('Send')
    await waitFor(() => expect(text('error')).toBeTruthy())

    await press('New Order')
    // Still no connection: say so, and never fall back to the session before.
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.queryByTestId('session')).toBeNull()
    state.offline = state.lost = false
    await user.click(retry)
    await welcome()
    expect([text('session'), text('order'), text('screen')]).toEqual(['S2', '', 'menu'])
  })
})

it('a reloaded kiosk closes the session whose order did not arrive, a sent order alone never does', async () => {
  sessionStorage.clear()
  localStorage.setItem('ury_device_id', 'D')
  localStorage.setItem('ury_device_credential', 'C')
  const user = userEvent.setup()
  const state = server('Kiosk', 'Portrait Kiosk')
  const page = render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Welcome' }))
  await ready()
  await user.click(screen.getByRole('button', { name: 'Add' }))
  state.cut = true
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(text('error')).toBeTruthy())
  // The connection is back for the look-up before the next send, which also fails.
  state.offline = false
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(state.offline).toBe(true))
  await waitFor(() => expect(text('error')).toBeTruthy())
  expect(state.closed).toEqual([])
  page.unmount()

  state.offline = state.cut = false
  render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Welcome' }))
  await ready()
  expect(text('session')).toBe('S2')
  expect(state.closed).toEqual(['S1'])
})
