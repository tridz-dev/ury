import { describe, expect, it } from 'vitest'
import type { PortalPayment } from './api'
import { newPaymentKey, paymentOffered } from './onlinePayment'

const cfg = (order_types: string[]): PortalPayment => ({
  provider: 'mock',
  environment: 'test',
  order_types,
  endpoints: { create: 'c', status: 's' },
})

describe('onlinePayment', () => {
  it('offers payment only for the order types the server lists', () => {
    expect(paymentOffered(null, 'Delivery')).toBe(false)
    expect(paymentOffered(cfg([]), 'Take Away')).toBe(true)
    expect(paymentOffered(cfg(['Delivery']), 'Take Away')).toBe(false)
    expect(paymentOffered(cfg(['Delivery']), 'Delivery')).toBe(true)
  })

  it('keys match the server pattern', () => {
    const k = newPaymentKey()
    expect(k).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(newPaymentKey()).not.toBe(k)
  })
})
