import { describe, expect, it } from 'vitest'
import { buildBoard, CallTracker, callsDue, type BoardOrder } from './boardModel'

const MIN = 60_000

describe('buildBoard', () => {
  it('splits preparing and ready by number, sorted numerically, hides finished', () => {
    const orders: BoardOrder[] = [
      { orderNumber: 'K12', state: 'preparing' },
      { orderNumber: 'K3', state: 'received' },
      { orderNumber: 'A7', state: 'called', calledAt: 0 },
      { orderNumber: 'P1', state: 'collected', calledAt: 0 },
      { orderNumber: 'P2', state: 'no_show' },
      { orderNumber: 'P4', state: 'cancelled' },
    ]
    expect(buildBoard(orders, MIN)).toEqual({ preparing: ['K3', 'K12'], ready: ['A7'], askAtCounter: [] })
  })

  it('moves a called order to Ask at counter after the 3 and 6 minute re-calls', () => {
    const o: BoardOrder[] = [{ orderNumber: 'A1', state: 'called', calledAt: 0 }]
    expect(buildBoard(o, 8 * MIN).ready).toEqual(['A1'])
    expect(buildBoard(o, 9 * MIN)).toEqual({ preparing: [], ready: [], askAtCounter: ['A1'] })
  })
})

describe('re-call', () => {
  it('counts calls at 0, 3 and 6 minutes', () => {
    expect(callsDue(0, 0)).toBe(1)
    expect(callsDue(0, 3 * MIN - 1)).toBe(1)
    expect(callsDue(0, 3 * MIN)).toBe(2)
    expect(callsDue(0, 6 * MIN)).toBe(3)
  })

  it('announces each call once and stops after ask-at-counter', () => {
    const t = new CallTracker()
    const o: BoardOrder[] = [{ orderNumber: 'A1', state: 'called', calledAt: 0 }]
    expect(t.due(o, 0)).toEqual(['A1'])
    expect(t.due(o, MIN)).toEqual([])
    expect(t.due(o, 3 * MIN)).toEqual(['A1'])
    expect(t.due(o, 4 * MIN)).toEqual([])
    expect(t.due(o, 6 * MIN)).toEqual(['A1'])
    expect(t.due(o, 9 * MIN)).toEqual([])
  })

  it('forgets collected orders so a reused number would be called again', () => {
    const t = new CallTracker()
    t.due([{ orderNumber: 'A1', state: 'called', calledAt: 0 }], 0)
    t.due([{ orderNumber: 'A1', state: 'collected' }], MIN)
    expect(t.due([{ orderNumber: 'A1', state: 'called', calledAt: 2 * MIN }], 2 * MIN)).toEqual(['A1'])
  })
})
