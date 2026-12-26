import { beforeEach, describe, expect, it } from 'vitest'
import { clearCartLines, loadCartLines, loadOrderExtras, saveCartLines, saveOrderExtras, sessionStorageKey } from './cartStorage'
import { getIdempotencyKey } from './idempotency'
import { sha256Hex } from './sha256'

const TOKEN = 'f3a9c0de1b2c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6'

function storedText(): string {
  const parts: string[] = []
  for (const store of [localStorage, sessionStorage]) {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i)!
      parts.push(key, store.getItem(key) ?? '')
    }
  }
  return parts.join('\n')
}

describe('cart storage keys', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('keys on a hash of the session token', () => {
    expect(sessionStorageKey(TOKEN)).toBe(sha256Hex(TOKEN))
    expect(sessionStorageKey(TOKEN)).toMatch(/^[0-9a-f]{64}$/)
    expect(sessionStorageKey(TOKEN)).not.toContain(TOKEN)
  })

  it('never writes the raw token to storage, for the cart, the extras or the idempotency key', () => {
    saveCartLines(TOKEN, [{ item: 'TEA', qty: 2 }])
    saveOrderExtras(TOKEN, { invoice: 'INV-1', charges_total: 5 })
    getIdempotencyKey(TOKEN, [{ item: 'TEA', qty: 2 }])
    expect(storedText()).not.toContain(TOKEN)
    expect(localStorage.getItem('ury_order_cart:' + sha256Hex(TOKEN))).toContain('TEA')
    expect(localStorage.getItem('ury_order_extras:' + sha256Hex(TOKEN))).toContain('INV-1')
  })

  it('reads back what it saved and keeps sessions apart', () => {
    saveCartLines(TOKEN, [{ item: 'TEA', qty: 2 }])
    saveOrderExtras(TOKEN, { invoice: 'INV-1', charges_total: 5 })
    expect(loadCartLines(TOKEN)).toEqual([{ item: 'TEA', qty: 2 }])
    expect(loadCartLines('other')).toEqual([])
    expect(loadOrderExtras(TOKEN, 'INV-1')?.charges_total).toBe(5)
    expect(loadOrderExtras(TOKEN, 'INV-2')).toBeNull()
    clearCartLines(TOKEN)
    expect(loadCartLines(TOKEN)).toEqual([])
    expect(localStorage.length).toBe(1)
  })
})
