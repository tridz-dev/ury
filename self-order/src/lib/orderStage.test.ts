import { describe, expect, it } from 'vitest'
import type { CustomerKitchenStatus, OrderStatus } from './api'
import { deriveStage } from './orderStage'

const kitchen = (stage: CustomerKitchenStatus['stage'], invoice: string | null = 'POS-1'): CustomerKitchenStatus => ({
  invoice, stage, items: {},
})
const status = (o: Partial<OrderStatus> = {}): OrderStatus => ({ session_status: 'Active', invoice: 'POS-1', ...o })

describe('deriveStage', () => {
  it('is null before there is an order', () => {
    expect(deriveStage(null, null)).toBeNull()
    expect(deriveStage(kitchen(null, null), status({ invoice: null }))).toBeNull()
  })
  it.each([
    ['QUEUED', 'received'],
    ['IN_PREPARATION', 'preparing'],
    ['READY', 'ready'],
    ['SERVED', 'ready'],
  ] as const)('maps kitchen %s to %s', (state, expected) => {
    expect(deriveStage(kitchen(state), status())).toBe(expected)
  })
  it('is received when the kitchen has nothing yet', () => {
    expect(deriveStage(null, status())).toBe('received')
  })
  it('a printed bill leaves the kitchen progress, a closed one ends it', () => {
    expect(deriveStage(kitchen('IN_PREPARATION'), status({ billed: true }))).toBe('preparing')
    expect(deriveStage(kitchen('READY'), status({ billed: true, submitted: true }))).toBe('paid')
  })
})

describe('cancelled orders', () => {
  it('is cancelled, and final, when the server says so', async () => {
    const { isTerminal } = await import('./orderStage')
    const stage = deriveStage(kitchen('IN_PREPARATION'), status({ cancelled: true }))
    expect(stage).toBe('cancelled')
    expect(isTerminal(stage)).toBe(true)
  })
})
