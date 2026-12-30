import { describe, expect, it, vi } from 'vitest'

vi.mock('@ury/core', () => ({
  call: { post: vi.fn() },
  parseFrappeError: (e: unknown, f = '') => (e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : f),
}))

import { mapAccountError } from './accountErrors'

describe('mapAccountError', () => {
  it('treats 403 and a not-verified refusal as an expired verification', () => {
    expect(mapAccountError({ httpStatus: 403, message: '' }).kind).toBe('auth')
    expect(mapAccountError({ message: 'Please verify your mobile number first.' }).kind).toBe('auth')
  })
  it('maps rate limits, network failures and refusals', () => {
    expect(mapAccountError({ httpStatus: 429, message: '' }).kind).toBe('rate-limited')
    expect(mapAccountError(new TypeError('Failed to fetch')).kind).toBe('network')
    expect(mapAccountError({ httpStatus: 417, message: 'kitchen secret' }).kind).toBe('refused')
  })
  it('never shows server or technical wording', () => {
    const e = mapAccountError({ httpStatus: 500, message: 'Traceback frappe.exceptions secret detail' })
    expect(e.kind).toBe('unavailable')
    expect(e.message).not.toMatch(/secret|Traceback|frappe/i)
    expect(mapAccountError({ httpStatus: 417, message: 'kitchen secret' }).message).not.toContain('secret')
  })
})
