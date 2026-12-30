import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PortalPayment } from '../../lib/api'

const getStatus = vi.hoisted(() => vi.fn())
vi.mock('../../lib/api', () => ({ getStatus }))

import OnlinePaymentStep from './OnlinePaymentStep'

const config: PortalPayment = {
  provider: 'mock',
  environment: 'test',
  order_types: [],
  endpoints: {
    create: 'pay_app.payment.create',
    status: 'pay_app.payment.status',
    mock_checkout: 'pay_app.payment.mock_checkout',
  },
}

/** Fake server with the payments.v1 state machine. */
function fakeServer(opts: { available?: boolean; delayed?: boolean } = {}) {
  let state = 'CREATED'
  let n = 0
  let statusCalls = 0
  const calls: { url: string; init: RequestInit }[] = []
  const pay = () => ({
    payment: `PAY-${n}`,
    status: state.toLowerCase(),
    state,
    provider: 'mock',
    amount: { amount: '25.00', currency: 'AED' },
    ...(state === 'FAILED' ? { failure_reason: 'card_declined' } : {}),
  })
  const reply = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
  const fetchMock = vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, init })
    if (url.includes('payment.create')) {
      if (opts.available === false)
        return reply(501, { error: { code: 'PAYMENT_NOT_AVAILABLE', message: 'Please pay at the counter.' } })
      if (n === 0 || ['FAILED', 'CANCELLED'].includes(state)) {
        n++
        state = 'CREATED'
      }
      return reply(200, { message: pay() })
    }
    if (url.includes('mock_checkout')) {
      const outcome = JSON.parse(String(init.body)).outcome
      state =
        outcome === 'pay'
          ? opts.delayed && state !== 'REQUIRES_ACTION'
            ? 'PENDING'
            : 'CAPTURED'
          : outcome === 'fail'
            ? 'FAILED'
            : outcome === 'action'
              ? 'REQUIRES_ACTION'
              : 'CANCELLED'
      return reply(200, { message: pay() })
    }
    statusCalls++
    if (opts.delayed && state === 'PENDING' && url.includes('refresh=true') && statusCalls > 1) state = 'CAPTURED'
    return reply(200, { message: pay() })
  })
  return { fetchMock, calls }
}

function renderStep(maxPolls = 0) {
  return render(<OnlinePaymentStep config={config} session="SESS-1" invoice="ACC-PSINV-1" pollMs={0} maxPolls={maxPolls} />)
}

async function click(testId: string) {
  await act(async () => {
    fireEvent.click(await screen.findByTestId(testId))
  })
}

describe('OnlinePaymentStep (mock provider)', () => {
  let server: ReturnType<typeof fakeServer>
  const install = (s: ReturnType<typeof fakeServer>) => {
    server = s
    vi.stubGlobal('fetch', s.fetchMock)
  }
  beforeEach(() => install(fakeServer()))
  afterEach(() => vi.unstubAllGlobals())

  it('pays: sends session and idempotency headers, shows paid', async () => {
    renderStep()
    await click('payment-start')
    expect(screen.getByTestId('mockpay-amount')).toHaveTextContent('AED 25.00')
    expect(screen.getByText('TEST')).toBeInTheDocument()
    const headers = server.calls[0].init.headers as Record<string, string>
    expect(headers['X-Ury-Session']).toBe('SESS-1')
    expect(headers['Idempotency-Key']).toMatch(/^pay_[A-Za-z0-9]{8,}$/)
    expect(JSON.parse(String(server.calls[0].init.body))).toEqual({ order: 'ACC-PSINV-1', method: 'online' })
    await click('mockpay-pay')
    expect(await screen.findByTestId('payment-paid')).toHaveTextContent('Paid AED 25.00')
  })

  it('fails, then retry pays with a new key', async () => {
    renderStep()
    await click('payment-start')
    await click('mockpay-fail')
    expect(await screen.findByTestId('payment-failed')).toHaveTextContent('declined')
    await click('payment-start')
    await click('mockpay-pay')
    expect(await screen.findByTestId('payment-paid')).toBeInTheDocument()
    const keys = server.calls
      .filter((c) => c.url.includes('payment.create'))
      .map((c) => (c.init.headers as Record<string, string>)['Idempotency-Key'])
    expect(new Set(keys).size).toBe(2)
  })

  it('needs action shows the verify challenge, confirm pays', async () => {
    renderStep()
    await click('payment-start')
    await click('mockpay-action')
    expect(await screen.findByText('Verify payment')).toBeInTheDocument()
    expect(screen.queryByTestId('mockpay-action')).toBeNull()
    await click('mockpay-pay')
    expect(await screen.findByTestId('payment-paid')).toBeInTheDocument()
  })

  it('delayed confirmation: pending, then check again', async () => {
    install(fakeServer({ delayed: true }))
    renderStep(1)
    await click('payment-start')
    await click('mockpay-pay')
    expect(await screen.findByTestId('payment-pending')).toBeInTheDocument()
    await click('payment-check')
    await waitFor(() => expect(screen.getByTestId('payment-paid')).toBeInTheDocument())
  })

  it('cancel returns to Pay online', async () => {
    renderStep()
    await click('payment-start')
    await click('mockpay-cancel')
    expect(await screen.findByTestId('payment-start')).toHaveTextContent('Pay online')
    expect(screen.queryByTestId('mockpay-sheet')).toBeNull()
  })

  it('unavailable falls back to the counter', async () => {
    install(fakeServer({ available: false }))
    renderStep()
    await click('payment-start')
    expect(await screen.findByTestId('payment-unavailable')).toHaveTextContent('counter')
  })

  describe('when the payment service says the order was paid before', () => {
    const refuse = () => vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: 'ALREADY_PAID', message: 'This order is already paid.' } }), { status: 409 })))
    const onPaid = vi.fn()
    async function tapPay() {
      onPaid.mockReset()
      refuse()
      render(<OnlinePaymentStep config={config} session="SESS-1" invoice="ACC-PSINV-1" paid={undefined} onPaid={onPaid} />)
      await click('payment-start')
    }

    it('shows paid when the server says the whole bill is', async () => {
      getStatus.mockResolvedValue({ session_status: 'Active', invoice: 'ACC-PSINV-1', fully_paid_online: true })
      await tapPay()
      expect(await screen.findByTestId('payment-paid')).toBeInTheDocument()
      expect(getStatus).toHaveBeenCalledWith('SESS-1')
      expect(onPaid).toHaveBeenCalledTimes(1)
    })

    it('does not when items were added since, or it was refunded', async () => {
      getStatus.mockResolvedValue({ session_status: 'Active', invoice: 'ACC-PSINV-1', fully_paid_online: false })
      await tapPay()
      expect(await screen.findByTestId('payment-unavailable')).toHaveTextContent('If something is still due')
      expect(screen.queryByTestId('payment-paid')).toBeNull()
      expect(onPaid).not.toHaveBeenCalled()
    })

    it('does not when the server cannot be asked', async () => {
      getStatus.mockRejectedValue(new TypeError('Failed to fetch'))
      await tapPay()
      expect(await screen.findByTestId('payment-failed')).toBeInTheDocument()
      expect(onPaid).not.toHaveBeenCalled()
    })
  })

  it('offers to pay again when more is due after a payment on this page', async () => {
    const step = (paid: boolean) => <OnlinePaymentStep config={config} session="SESS-1" invoice="ACC-PSINV-1" paid={paid} pollMs={0} maxPolls={0} />
    const { rerender } = render(step(false))
    await click('payment-start')
    rerender(step(true))
    await click('mockpay-pay')
    expect(await screen.findByTestId('payment-paid')).toBeInTheDocument()
    rerender(step(false))
    expect(await screen.findByTestId('payment-start')).toBeInTheDocument()
  })
})
