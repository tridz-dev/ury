import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const call = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@ury/core', async (actual) => ({ ...(await actual<typeof import('@ury/core')>()), call }))
vi.mock('./lib/availability', () => ({ getItemAvailability: async () => ({ sellable: true }), getAvailabilityMessage: () => '' }))
vi.mock('./layouts/shared/KioskGate', () => ({
  default: function Gate({ children }: { children: ReactNode }) {
    const [started, setStarted] = useState(false)
    return started ? children : <button onClick={() => setStarted(true)}>Welcome</button>
  },
}))

import App from './App'
import { clearPendingOrder } from './lib/idempotency'
import './layouts/PortraitKioskLayout'
import './layouts/LandscapeKioskLayout'
import './layouts/TabletLayout'

const LAYOUTS = [['Kiosk', 'Portrait Kiosk'], ['Kiosk', 'Landscape Kiosk'], ['Table Tablet', 'Tablet']] as const

function server(source: string, layout: string, idle: number | undefined = 90) {
  const state = {
    opened: 0, offline: false, shut: false, hang: false, sent: [] as string[], paid: false,
    status: 'Requested' as string | null, due: 1 as number | null, closed: [] as string[],
  }
  async function handle(method: string, args: Record<string, string>) {
    const name = method.split('.').pop()
    if (state.offline) throw new TypeError('Failed to fetch')
    const invoice = state.sent.includes(args.session) ? `INV-${args.session}` : null
    const order = { invoice, items: invoice ? [{ item_code: 'TEA', item_name: 'TEA', qty: 1, comment: null, rate: 1, amount: 1 }] : [], grand_total: 1, amount_due: invoice ? state.due : 0, billed: false }
    switch (name) {
      case 'get_ordering_context':
        return {
          session: `S${++state.opened}`, source, layout, branch: 'B', company: 'C', table: null,
          capabilities: { customer_payment_enabled: true, add_to_running_table_enabled: true }, session_idle_timeout_minutes: 30, idle_timeout_seconds: idle,
        }
      case 'get_customer_menu':
        return { items: [{ item: 'TEA', item_name: 'TEA', rate: 1, disabled: 0, course: 'Drinks', course_label: 'Drinks' }] }
      case 'get_order_status':
        return { session_status: 'Active', invoice, fully_paid_online: state.paid }
      case 'get_payment_status':
        return { status: state.status }
      case 'create_payment_request':
        return { payment_request: 'PR', payment_url: null, amount: 1, currency: 'AED' }
      case 'get_customer_order':
        if (args.close_if_missing) state.closed.push(args.session)
        return { ...order, ...(args.idempotency_key ? { received: null } : {}) }
      case 'keep_session_open':
        return { session_status: 'Active', invoice }
      case 'add_customer_items':
        if (state.shut) throw { httpStatus: 403, error_code: 'SESSION_CLOSED' }
        if (state.hang) return new Promise(() => {})
        state.sent.push(args.session)
        return { ...order, invoice: `INV-${args.session}`, amount_due: state.due }
    }
    throw new Error(`unexpected call ${method}`)
  }
  const send = async (method: string, args: Record<string, string>) => ({ message: await handle(method, args) })
  call.get.mockReset().mockImplementation(send)
  call.post.mockReset().mockImplementation(send)
  return state
}

const wait = async (seconds: number) => {
  for (let i = 0; i < seconds; i++) await act(() => vi.advanceTimersByTimeAsync(1000))
}
const settle = () => act(() => vi.advanceTimersByTimeAsync(50))
const press = async (name: string | RegExp) => {
  const button = screen.getAllByRole('button', { name })[0]
  fireEvent.pointerDown(button)
  fireEvent.click(button)
  await settle()
}
const warning = () => screen.queryByText('Still there?')

describe.each(LAYOUTS)('an abandoned %s (%s)', (source, layout) => {
  const start = async () => {
    await settle()
    if (source === 'Kiosk') await press('Welcome')
  }
  const startOver = () => {
    if (source === 'Kiosk') expect(screen.getByRole('button', { name: 'Welcome' })).toBeInTheDocument()
  }
  const sent = () => call.post.mock.calls.some(([m]) => m.endsWith('add_customer_items'))
  /** From the menu through the cart to the order button. */
  const send = async () => {
    for (let i = 0; i < 5 && !sent(); i++) {
      const next = screen.queryAllByRole('button', { name: /place order|checkout/i })
      await press((next[next.length - 1] ?? screen.getAllByRole('button', { name: /cart|item/i })[0]).textContent!)
    }
    expect(sent()).toBe(true)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    sessionStorage.clear()
    localStorage.clear()
    clearPendingOrder('S1') // also kept in memory
    localStorage.setItem('ury_device_id', 'D')
    localStorage.setItem('ury_device_credential', 'C')
  })
  afterEach(() => vi.useRealTimers())

  it('counts down, then clears the cart after the time set on the device', async () => {
    const state = server(source, layout)
    render(<App />)
    await start()
    await press(/TEA/)
    await wait(74)
    expect(warning()).toBeNull()
    await wait(6)
    expect(warning()).toBeInTheDocument()
    expect(screen.getByText('Your cart will be cleared in 10 s.')).toBeInTheDocument()
    expect(state.opened).toBe(1)
    await wait(11)
    expect(state.opened).toBe(2)
    expect(warning()).toBeNull()
    startOver()
  })

  it('any touch keeps the order', async () => {
    const state = server(source, layout)
    render(<App />)
    await start()
    await press(/TEA/)
    await wait(80)
    fireEvent.pointerDown(document.body)
    await wait(60)
    expect([state.opened, warning()]).toEqual([1, null])
    await wait(20)
    await press("I'm still here")
    expect(warning()).toBeNull()
    await wait(60)
    expect(state.opened).toBe(1)
  })

  it('says that a placed order stays, and what happens to the rest', async () => {
    const state = server(source, layout)
    render(<App />)
    await start()
    await press(/TEA/)
    await send()
    await wait(80)
    expect(screen.getByText(/^Your order is placed\. This screen will start over in \d+ s\.$/)).toBeInTheDocument()
    await press("I'm still here")
    await press(/add more/i)
    await press(/TEA/)
    await wait(80)
    expect(screen.getByText(/^Your order is placed\. The items still in your cart will be cleared in \d+ s\.$/)).toBeInTheDocument()
    expect(state.opened).toBe(1)
  })

  it('asks whose order it is before the next guest can add to one with an open payment', async () => {
    const state = server(source, layout)
    render(<App />)
    await start()
    await press(/TEA/)
    await send()
    await press(/add more/i)
    await press(/TEA/)
    // To the checkout, where the guest pays online.
    for (let i = 0; i < 5 && !screen.queryAllByRole('button', { name: 'Pay Online' }).length; i++) {
      const next = screen.queryAllByRole('button', { name: /checkout/i })
      await press((next[next.length - 1] ?? screen.getAllByRole('button', { name: /cart|item/i })[0]).textContent!)
    }
    await press('Pay Online')
    // The first button only picks the way to pay on some layouts.
    if (!call.post.mock.calls.some(([m]) => m.endsWith('create_payment_request'))) {
      fireEvent.click(screen.getAllByRole('button', { name: 'Pay Online' }).pop()!)
      await settle()
    }
    await wait(80)
    expect(screen.getByText(/^If your payment is finished, .* \d+ s\. If not, it stays on your order\.$/)).toBeInTheDocument()
    await wait(12)
    expect(state.opened).toBe(1)
    expect(screen.getByText('Is this your order?')).toBeInTheDocument()
    expect(screen.getByTestId('order-cover')).toHaveClass('fixed', 'inset-0', 'bg-background')
    // Escape and the area around it are not an answer.
    fireEvent.keyDown(document, { key: 'Escape' })
    await wait(100)
    expect(screen.getByText('Is this your order?')).toBeInTheDocument()
    expect(warning()).toBeNull()
    await press('Yes, continue')
    expect([screen.queryByText('Is this your order?'), state.opened]).toEqual([null, 1])

    await wait(92)
    await press('No, start a new order')
    expect(state.opened).toBe(2)
    startOver()
    expect(screen.queryByText('Is this your order?')).toBeNull()
  })

  it('after a reload asks whose order it is, and goes on asking about its payment', async () => {
    if (source === 'Kiosk') return // starts at its welcome steps
    const state = server(source, layout)
    const page = render(<App />)
    await start()
    await press(/TEA/)
    await send()
    page.unmount()
    render(<App />)
    await settle()
    expect(state.opened).toBe(1)
    expect(screen.getByText('Is this your order?')).toBeInTheDocument()
    expect(screen.getByTestId('order-cover')).toBeInTheDocument()

    // Nobody answers. The payment is still open, so the order stays, behind the question.
    await wait(95)
    expect(state.opened).toBe(1)
    expect(screen.getByText('Is this your order?')).toBeInTheDocument()
    await press('Yes, continue')
    expect(screen.queryByTestId('order-cover')).toBeNull()
    state.status = 'Paid'
    await wait(95)
    expect(state.opened).toBe(2)
    expect(screen.queryByText('Is this your order?')).toBeNull()
  })

  it('offers a new order when the restaurant has closed this one', async () => {
    const state = server(source, layout)
    render(<App />)
    await start()
    await press(/TEA/)
    state.shut = true
    await send()
    expect(screen.getByText('This order is closed')).toBeInTheDocument()
    expect(screen.getByText(/items in your cart were not sent/)).toBeInTheDocument()
    expect(screen.queryByText(/try again/i)).toBeNull()
    await press('Start a new order')
    expect(state.opened).toBe(2)
    startOver()
    expect(screen.queryByText('This order is closed')).toBeNull()
  })

  it('never clears while an order is being sent', async () => {
    const state = server(source, layout)
    render(<App />)
    await start()
    await press(/TEA/)
    state.hang = true
    await send()
    await wait(300)
    expect([state.opened, warning()]).toEqual([1, null])
  })
})

describe('with the session hook on a kiosk', () => {
  const ready = async (idle?: number) => {
    const state = server('Kiosk', 'Portrait Kiosk', idle)
    render(<App />)
    await settle()
    await press('Welcome')
    await press(/TEA/)
    return state
  }
  beforeEach(() => {
    vi.useFakeTimers()
    sessionStorage.clear()
    localStorage.clear()
    clearPendingOrder('S1') // also kept in memory
    localStorage.setItem('ury_device_id', 'D')
    localStorage.setItem('ury_device_credential', 'C')
  })
  afterEach(() => vi.useRealTimers())

  it('uses 90 seconds, not the time of the profile, when the server names none for the device', async () => {
    const state = server('Kiosk', 'Portrait Kiosk', undefined)
    call.get.mockImplementation(async (m: string, a: Record<string, string>) => {
      const reply = await call.post(m, a)
      if (m.endsWith('get_ordering_context')) delete reply.message.idle_timeout_seconds
      return reply
    })
    render(<App />)
    await settle()
    await press('Welcome')
    await press(/TEA/)
    await wait(91)
    expect(state.opened).toBe(2)
  })

  it('warns on the checkout screen too', async () => {
    await ready()
    if (!screen.queryByRole('button', { name: /checkout/i })) await press(/cart|item/i)
    await press(/checkout|place order/i)
    await wait(80)
    expect(warning()).toBeInTheDocument()
  })
})

it('a tablet nobody uses does not open a session every 90 seconds', async () => {
  vi.useFakeTimers()
  try {
    sessionStorage.clear()
    localStorage.clear()
    clearPendingOrder('S1') // also kept in memory
    localStorage.setItem('ury_device_id', 'D')
    localStorage.setItem('ury_device_credential', 'C')
    const state = server('Table Tablet', 'Tablet')
    render(<App />)
    await settle()
    await wait(600)
    expect([state.opened, warning()]).toEqual([1, null])
  } finally {
    vi.useRealTimers()
  }
})
