import { beforeEach, describe, expect, it, vi } from 'vitest'

const post = vi.fn()
vi.mock('@ury/core', () => ({
  call: { post: (...a: unknown[]) => post(...a) },
  parseFrappeError: (e: unknown, f = '') => (e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : f),
}))

import { isVerificationError, mapOtpError, requestOtp, verifyOtp } from './otp'
import { cancelMyOrder, listMyOrders } from './account'
import { cancelCustomerOrder } from './api'

const otp = {
  enabled: true, request: 'app.otp.req', verify: 'app.otp.ver',
  account: { orders: 'app.acct.orders', cancel: 'app.acct.cancel' },
}

describe('otp calls', () => {
  beforeEach(() => post.mockReset())

  it('uses the endpoint names from the portal context', async () => {
    post.mockResolvedValue({ message: { challenge: 'C1' } })
    await requestOtp(otp, '+971550000001', 'Branch')
    expect(post).toHaveBeenCalledWith('app.otp.req', { phone: '+971550000001', branch: 'Branch' })
    post.mockResolvedValue({ message: { token: 'T', phone: '+971550000001' } })
    expect((await verifyOtp(otp, '+971550000001', '123456', 'C1')).token).toBe('T')
    expect(post).toHaveBeenLastCalledWith('app.otp.ver', { phone: '+971550000001', code: '123456', challenge: 'C1' })
  })

  it('sends the token with account calls and the guest cancel', async () => {
    post.mockResolvedValue({ message: {} })
    await listMyOrders(otp, '+971550000001', 'TOK')
    expect(post).toHaveBeenLastCalledWith('app.acct.orders', { phone: '+971550000001', otp_token: 'TOK' })
    await cancelMyOrder(otp, '+971550000001', 'TOK', 'INV-1')
    expect(post).toHaveBeenLastCalledWith('app.acct.cancel', { phone: '+971550000001', otp_token: 'TOK', order: 'INV-1' })
    await cancelCustomerOrder('S', 'INV-1', 'TOK')
    expect(post).toHaveBeenLastCalledWith('ury.ury.api.self_ordering.cancel_customer_order', { session: 'S', invoice: 'INV-1', otp_token: 'TOK' })
    await cancelCustomerOrder('S', 'INV-1')
    expect(post).toHaveBeenLastCalledWith('ury.ury.api.self_ordering.cancel_customer_order', { session: 'S', invoice: 'INV-1' })
  })

  it('refuses an account call the server did not name', async () => {
    await expect(listMyOrders({ ...otp, account: {} }, '+1', 'T')).rejects.toThrow()
    expect(post).not.toHaveBeenCalled()
  })

  it('maps errors to generic text without the server wording', () => {
    expect(mapOtpError({ message: 'Invalid or expired code.' }, 'verify').kind).toBe('invalid')
    expect(mapOtpError({ message: 'We could not send a code right now.' }, 'request').kind).toBe('unavailable')
    expect(mapOtpError({ httpStatus: 429, message: '' }, 'request').kind).toBe('rate-limited')
    expect(mapOtpError(new TypeError('x'), 'verify').kind).toBe('network')
    expect(mapOtpError({ message: 'secret detail' }, 'verify').message).not.toContain('secret')
  })

  it('recognises a not-verified refusal', () => {
    expect(isVerificationError({ message: 'Please verify your mobile number first.' })).toBe(true)
    expect(isVerificationError({ message: 'Below minimum' })).toBe(false)
  })
})
