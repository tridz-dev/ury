/**
 * Provider-agnostic online payment client (contract payments.v1.md).
 *
 * The server owns the payment state. This page creates a payment for the
 * placed invoice, runs the provider's launcher (only the mock today), then
 * reads the status until it leaves the open states. Endpoint names come from
 * the ordering context (`portal.payment.endpoints`). Calls go straight to
 * `/api/method/<endpoint>` because v1 needs the X-Ury-Session and
 * Idempotency-Key headers.
 */
import type { PortalPayment } from './api'

export type PaymentState =
  | 'CREATED'
  | 'REQUIRES_ACTION'
  | 'PENDING'
  | 'AUTHORIZED'
  | 'CAPTURED'
  | 'FAILED'
  | 'CANCELLED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED'

export interface OnlinePayment {
  payment: string
  order?: string
  status: string
  state: PaymentState
  provider: string
  environment?: string
  amount: { amount: string; currency: string }
  failure_reason?: string
  client_payload?: Record<string, unknown>
}

export const OPEN_STATES: PaymentState[] = ['CREATED', 'REQUIRES_ACTION', 'PENDING', 'AUTHORIZED']
export const PAID_STATES: PaymentState[] = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED']

export type MockOutcome = 'pay' | 'fail' | 'action' | 'cancel'

export class PaymentApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

function baseUrl(): string {
  return (import.meta.env?.VITE_FRAPPE_BASE_URL as string | undefined) ?? ''
}

async function send(
  method: 'GET' | 'POST',
  endpoint: string,
  session: string,
  body: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<OnlinePayment> {
  const headers: Record<string, string> = { 'X-Ury-Session': session, Accept: 'application/json' }
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  let url = `${baseUrl()}/api/method/${endpoint}`
  const init: RequestInit = { method, headers, credentials: 'include' }
  if (method === 'GET') {
    url += `?${new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)]))}`
  } else {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const res = await fetch(url, init)
  const json = (await res.json().catch(() => ({}))) as {
    message?: OnlinePayment
    error?: { code: string; message: string }
  }
  if (!res.ok || json.error) {
    const e = json.error
    throw new PaymentApiError(res.status, e?.code ?? 'NETWORK', e?.message ?? 'Payment request failed.')
  }
  return json.message as OnlinePayment
}

export function newPaymentKey(): string {
  const c = globalThis.crypto
  const raw = c && typeof c.randomUUID === 'function' ? c.randomUUID() : `${Date.now()}${Math.random()}`
  return `pay_${raw.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 64)
}

export function createPayment(cfg: PortalPayment, session: string, invoice: string, key: string) {
  return send('POST', cfg.endpoints.create, session, { order: invoice, method: 'online' }, key)
}

export function getPayment(cfg: PortalPayment, session: string, payment: string, refresh = false) {
  return send('GET', cfg.endpoints.status, session, refresh ? { payment, refresh: true } : { payment })
}

export function mockCheckout(cfg: PortalPayment, session: string, payment: string, outcome: MockOutcome) {
  if (!cfg.endpoints.mock_checkout) throw new PaymentApiError(404, 'NOT_FOUND', 'Mock checkout is off.')
  return send('POST', cfg.endpoints.mock_checkout, session, { payment, outcome })
}

/** Online payment is offered for this order type (the server lists the allowed ones). */
export function paymentOffered(cfg: PortalPayment | null | undefined, orderType?: string | null): boolean {
  if (!cfg) return false
  if (!cfg.order_types?.length) return true
  return !!orderType && cfg.order_types.includes(orderType)
}

export const isOpen = (p: OnlinePayment) => OPEN_STATES.includes(p.state)
export const isPaid = (p: OnlinePayment) => PAID_STATES.includes(p.state)
