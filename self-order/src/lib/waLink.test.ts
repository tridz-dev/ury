import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hasWaHint,
  linkOrderRef,
  loadWaSession,
  parseWaDestination,
  peekWaDestination,
  resetWaLinkForTest,
  stripWaDestination,
  takeWaDestination,
  WA_READONLY_OTP,
  WA_SESSION_METHOD,
} from './waLink'

const json = (body: unknown, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(body) } as Response)
const clearHint = () => (document.cookie = 'urysquare_wa_hint=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/')

describe('waLink destinations', () => {
  afterEach(() => {
    resetWaLinkForTest()
    window.history.replaceState(null, '', '/')
  })

  it('reads every /w destination', () => {
    expect(parseWaDestination('?order=ACC-SINV-1')).toEqual({ kind: 'order', ref: 'ACC-SINV-1' })
    expect(parseWaDestination('?receipt=R%201')).toEqual({ kind: 'receipt', ref: 'R 1' })
    expect(parseWaDestination('?voucher=V-9')).toEqual({ kind: 'voucher', ref: 'V-9' })
    expect(parseWaDestination('?view=points')).toEqual({ kind: 'points' })
    expect(parseWaDestination('?view=card')).toEqual({ kind: 'card' })
    expect(parseWaDestination('?view=status')).toBeNull()
    expect(parseWaDestination('?mode=takeaway&branch=B')).toBeNull()
  })

  it('cleans only its own params from the URL', () => {
    expect(stripWaDestination('?order=X&mode=delivery')).toBe('?mode=delivery')
    expect(stripWaDestination('?view=status')).toBe('?view=status')
    expect(stripWaDestination('?view=card')).toBe('')
  })

  it('keeps the destination across a later query rewrite and hands it out once', () => {
    window.history.replaceState(null, '', '/ury/order?order=INV-7')
    expect(peekWaDestination()).toEqual({ kind: 'order', ref: 'INV-7' })
    expect(window.location.search).toBe('')
    window.history.replaceState(null, '', '/ury/order?mode=takeaway&branch=B')
    expect(takeWaDestination()).toEqual({ kind: 'order', ref: 'INV-7' })
    expect(takeWaDestination()).toBeNull()
  })

  it('keeps the destination across the branch picker page reload, then forgets it', () => {
    window.history.replaceState(null, '', '/ury/order?order=INV-8')
    expect(peekWaDestination()).toEqual({ kind: 'order', ref: 'INV-8' })
    resetWaLinkForTest(true) // a full page load: module state gone, sessionStorage kept
    window.history.replaceState(null, '', '/ury/order?mode=takeaway&branch=B')
    expect(takeWaDestination()).toEqual({ kind: 'order', ref: 'INV-8' })
    resetWaLinkForTest(true)
    expect(peekWaDestination()).toBeNull()
  })

  it('drops a kept destination older than ten minutes', () => {
    window.sessionStorage.setItem('urysquare_wa_dest', JSON.stringify({ d: { kind: 'card' }, at: Date.now() - 11 * 60 * 1000 }))
    expect(peekWaDestination()).toBeNull()
    expect(window.sessionStorage.getItem('urysquare_wa_dest')).toBeNull()
  })
})

describe('loadWaSession', () => {
  afterEach(() => {
    resetWaLinkForTest()
    clearHint()
  })

  it('asks nothing without the hint cookie', async () => {
    const f = vi.fn()
    expect(hasWaHint()).toBe(false)
    expect(await loadWaSession(f as unknown as typeof fetch)).toBeNull()
    expect(f).not.toHaveBeenCalled()
  })

  it('returns phone + token (and member) like verify_otp, once per page', async () => {
    document.cookie = 'urysquare_wa_hint=1; path=/'
    const f = vi.fn(() =>
      json({ message: { signed_in: true, phone: '+971550000001', token: 'T.s', scope: 'wa', member: { balance: 40 } } }),
    )
    const a = await loadWaSession(f as unknown as typeof fetch)
    await loadWaSession(f as unknown as typeof fetch)
    expect(a).toEqual({ phone: '+971550000001', token: 'T.s', member: { balance: 40 }, name: null, via: 'wa' })
    expect(f).toHaveBeenCalledTimes(1)
    expect(f).toHaveBeenCalledWith(WA_SESSION_METHOD, expect.objectContaining({ credentials: 'same-origin' }))
  })

  it('carries the display name the session returns (checkout prefill)', async () => {
    document.cookie = 'urysquare_wa_hint=1; path=/'
    const f = () => json({ message: { signed_in: true, phone: '+971550000001', token: 'T.s', scope: 'wa', name: '  Safwan ' } })
    expect((await loadWaSession(f as unknown as typeof fetch))?.name).toBe('Safwan')
  })

  it('names an order link only while a link session hint exists', () => {
    expect(linkOrderRef({ kind: 'order', ref: 'SC-1' }, 'urysquare_wa_hint=1')).toBe('SC-1')
    expect(linkOrderRef({ kind: 'receipt', ref: 'SC-2' }, 'a=b; urysquare_wa_hint=1')).toBe('SC-2')
    expect(linkOrderRef({ kind: 'order', ref: 'SC-1' }, '')).toBeNull()
    expect(linkOrderRef({ kind: 'points' }, 'urysquare_wa_hint=1')).toBeNull()
    expect(linkOrderRef(null, 'urysquare_wa_hint=1')).toBeNull()
    expect(WA_READONLY_OTP.account).toEqual({ orders: 'urysquare.account.list_my_orders' })  // read-only: no reorder, no cancel
  })

  it('is null when signed out, refused or offline', async () => {
    document.cookie = 'urysquare_wa_hint=1; path=/'
    expect(await loadWaSession((() => json({ message: { signed_in: false } })) as unknown as typeof fetch)).toBeNull()
    resetWaLinkForTest()
    expect(await loadWaSession((() => json({}, false)) as unknown as typeof fetch)).toBeNull()
    resetWaLinkForTest()
    expect(await loadWaSession((() => Promise.reject(new TypeError('x'))) as unknown as typeof fetch)).toBeNull()
  })
})
