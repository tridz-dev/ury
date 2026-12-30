import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const otpApi = vi.hoisted(() => ({ requestOtp: vi.fn(), verifyOtp: vi.fn() }))
vi.mock('../lib/otp', async (orig) => ({ ...(await orig<typeof import('../lib/otp')>()), ...otpApi }))
vi.mock('@ury/core', () => ({ call: {}, parseFrappeError: (e: unknown) => (e as Error)?.message ?? '' }))

import { useOtpVerification } from './useOtpVerification'
import { clearVerified, getVerified, setVerified as setVerifiedForTest } from '../lib/otpSession'

const PHONE = '+971550000001'
const cfg = { enabled: true, request: 'r', verify: 'v', max_attempts: 3, resend_seconds: 30 }
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '')
const tok = (exp: number) => `${b64({ exp })}.s`

const setup = (otp = cfg, session = 'S1') => renderHook(() => useOtpVerification(session, otp, 'Branch'))

describe('useOtpVerification', () => {
  beforeEach(() => {
    sessionStorage.clear()
    otpApi.requestOtp.mockReset()
    otpApi.verifyOtp.mockReset()
    otpApi.requestOtp.mockResolvedValue({ challenge: 'C1', resend_in: 30 })
  })
  afterEach(() => vi.useRealTimers())

  it('restores a stored verification when the session arrives after the first render (full page load)', () => {
    const t = tok(Math.floor(Date.now() / 1000) + 1800)
    sessionStorage.clear()
    setVerifiedForTest('S9', { token: t, phone: PHONE })
    const { result, rerender } = renderHook(({ s }: { s: string | null }) => useOtpVerification(s, cfg, 'Branch'), {
      initialProps: { s: null as string | null },
    })
    expect(result.current.verified).toBeNull()
    rerender({ s: 'S9' })
    expect(result.current.status).toBe('verified')
    expect(result.current.tokenFor(PHONE)).toBe(t)
  })

  it('is off without the flag', () => {
    const { result } = renderHook(() => useOtpVerification('S', undefined, null))
    expect(result.current.enabled).toBe(false)
  })

  it('requests a code, counts down to resend, verifies and keeps the token by session', async () => {
    vi.useFakeTimers()
    const { result } = setup()
    await act(() => result.current.sendCode(PHONE))
    expect(otpApi.requestOtp).toHaveBeenCalledWith(cfg, PHONE, 'Branch')
    expect(result.current.status).toBe('code')
    expect(result.current.secondsLeft).toBe(30)
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(result.current.secondsLeft).toBe(20)
    const t = tok(Math.floor(Date.now() / 1000) + 1800)
    otpApi.verifyOtp.mockResolvedValue({ token: t, phone: PHONE, member: { balance: 120, tier_label: 'Gold' } })
    await act(() => result.current.submitCode(PHONE, '123456'))
    expect(otpApi.verifyOtp).toHaveBeenCalledWith(cfg, PHONE, '123456', 'C1')
    expect(result.current.status).toBe('verified')
    expect(result.current.tokenFor(PHONE)).toBe(t)
    expect(result.current.tokenFor('+971550000002')).toBeNull()
    expect(result.current.verified?.member?.balance).toBe(120)
    expect(getVerified('S1')?.token).toBe(t)
    clearVerified('S1')
  })

  it('rejects a malformed code without calling the server', async () => {
    const { result } = setup()
    await act(() => result.current.sendCode(PHONE))
    await act(() => result.current.submitCode(PHONE, '12'))
    expect(otpApi.verifyOtp).not.toHaveBeenCalled()
    expect(result.current.error).toMatch(/6-digit/)
  })

  it('locks after the allowed wrong codes and lets a new code be requested', async () => {
    const { result } = setup()
    await act(() => result.current.sendCode(PHONE))
    otpApi.verifyOtp.mockRejectedValue(new Error('Invalid or expired code.'))
    for (let i = 0; i < 2; i++) await act(() => result.current.submitCode(PHONE, '000000'))
    expect(result.current.status).toBe('code')
    await act(() => result.current.submitCode(PHONE, '000000'))
    expect(result.current.status).toBe('locked')
    expect(result.current.error).toMatch(/Too many/)
    await act(() => result.current.sendCode(PHONE))
    expect(result.current.status).toBe('code')
    expect(otpApi.requestOtp).toHaveBeenCalledTimes(2)
  })

  it('shows a cooldown when the request is rate limited', async () => {
    otpApi.requestOtp.mockRejectedValue({ httpStatus: 429, message: '' })
    const { result } = setup()
    await act(() => result.current.sendCode(PHONE))
    expect(result.current.status).toBe('idle')
    expect(result.current.secondsLeft).toBe(60)
    expect(result.current.error).toMatch(/wait a minute/)
  })

  it('keeps a generic message when sending fails', async () => {
    otpApi.requestOtp.mockRejectedValue(new Error('SMS gateway 500 internal'))
    const { result } = setup()
    await act(() => result.current.sendCode(PHONE))
    expect(result.current.error).toBe('We could not send a code right now. Please try again shortly.')
  })

  it('restores a verified phone after a reload and re-prompts when the server expires it', async () => {
    const t = tok(Math.floor(Date.now() / 1000) + 600)
    const a = setup(cfg, 'S-restore')
    expect(a.result.current.status).toBe('idle')
    await act(() => a.result.current.sendCode(PHONE))
    otpApi.verifyOtp.mockResolvedValue({ token: t, phone: PHONE })
    await act(() => a.result.current.submitCode(PHONE, '123456'))
    a.unmount()
    const b = setup(cfg, 'S-restore')
    expect(b.result.current.status).toBe('verified')
    act(() => b.result.current.expire())
    expect(b.result.current.status).toBe('expired')
    expect(b.result.current.tokenFor(PHONE)).toBeNull()
    expect(getVerified('S-restore')).toBeNull()
  })

  it('expires on its own when the token runs out', async () => {
    vi.useFakeTimers()
    const { result } = setup(cfg, 'S-timer')
    await act(() => result.current.sendCode(PHONE))
    otpApi.verifyOtp.mockResolvedValue({ token: tok(Math.floor(Date.now() / 1000) + 60), phone: PHONE })
    await act(() => result.current.submitCode(PHONE, '123456'))
    expect(result.current.status).toBe('verified')
    act(() => { vi.advanceTimersByTime(61_000) })
    expect(result.current.status).toBe('expired')
  })
})
