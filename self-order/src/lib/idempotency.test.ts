import { sha256Hex } from './sha256'
import { beforeEach, describe, expect, it } from 'vitest'
import { cartSignature, clearIdempotencyKey, getIdempotencyKey } from './idempotency'

const lines = [
  { item: 'TEA', qty: 2 },
  { item: 'CAKE', qty: 1, comment: 'no nuts' },
]

describe('idempotency key', () => {
  beforeEach(() => {
    sessionStorage.clear()
    clearIdempotencyKey('S1')
    clearIdempotencyKey('S2')
  })

  it('reuses the key for the same cart (retry, double tap)', () => {
    expect(getIdempotencyKey('S1', lines)).toBe(getIdempotencyKey('S1', [...lines].reverse()))
  })

  it('reuses the key after a reload (read back from sessionStorage)', () => {
    const key = getIdempotencyKey('S1', lines)
    // A reload loses module memory but keeps sessionStorage.
    expect(sessionStorage.getItem('ury_order_idem:' + sha256Hex('S1'))).toContain(key)
  })

  it('makes a new key when the cart changes', () => {
    const first = getIdempotencyKey('S1', lines)
    expect(getIdempotencyKey('S1', [{ item: 'TEA', qty: 3 }, lines[1]])).not.toBe(first)
  })

  it('makes a new key when a comment changes', () => {
    const first = getIdempotencyKey('S1', lines)
    expect(getIdempotencyKey('S1', [lines[0], { item: 'CAKE', qty: 1, comment: 'nuts ok' }])).not.toBe(first)
  })

  it('makes a new key when the variant or the add-ons change', () => {
    const keys = [{}, { variant: 'TEA-L' }, { addons: ['MILK'] }, { variant: 'TEA-L', addons: ['MILK'] }].map(
      (options) => getIdempotencyKey('S1', [{ item: 'TEA', qty: 1, ...options }]),
    )
    expect(new Set(keys).size).toBe(4)
  })

  it('makes a new key after the previous one is cleared', () => {
    const first = getIdempotencyKey('S1', lines)
    clearIdempotencyKey('S1')
    expect(getIdempotencyKey('S1', lines)).not.toBe(first)
  })

  it('keeps sessions apart', () => {
    expect(getIdempotencyKey('S1', lines)).not.toBe(getIdempotencyKey('S2', lines))
  })

  it('treats a missing comment and an empty one alike', () => {
    expect(cartSignature([{ item: 'A', qty: 1 }])).toBe(cartSignature([{ item: 'A', qty: 1, comment: '' }]))
  })
})
