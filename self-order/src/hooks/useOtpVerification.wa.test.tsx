import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const wa = vi.hoisted(() => ({ loadWaSession: vi.fn(), hasWaHint: vi.fn() }))
vi.mock('../lib/waLink', () => wa)
vi.mock('@ury/core', () => ({ call: {}, parseFrappeError: (e: unknown) => (e as Error)?.message ?? '' }))

import { useOtpVerification } from './useOtpVerification'
import { getVerified, setVerified } from '../lib/otpSession'

const PHONE = '+971550000001'
const cfg = { enabled: true, request: 'r', verify: 'v' }
const tok = (exp: number) => `${btoa(JSON.stringify({ exp, s: 'wa' })).replace(/=+$/, '')}.s`

describe('useOtpVerification with a one-tap WhatsApp link session', () => {
  beforeEach(() => {
    sessionStorage.clear()
    wa.loadWaSession.mockReset()
    wa.hasWaHint.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  it('adopts the link session like a verify_otp result, restoring first (no signed-out flash)', async () => {
    const t = tok(Math.floor(Date.now() / 1000) + 3600)
    wa.hasWaHint.mockReturnValue(true)
    wa.loadWaSession.mockResolvedValue({ phone: PHONE, token: t, member: { display_name: 'Aisha', balance: 120 } })
    const { result } = renderHook(() => useOtpVerification('S1', cfg, 'B'))
    expect(result.current.restoring).toBe(true)
    expect(result.current.status).toBe('idle')
    await waitFor(() => expect(result.current.status).toBe('verified'))
    expect(result.current.restoring).toBe(false)
    expect(result.current.tokenFor(PHONE)).toBe(t)
    expect(result.current.verified?.member?.balance).toBe(120)
    expect(getVerified('S1')?.token).toBe(t)
  })

  it('stays signed out when the link session is gone (expired or another browser)', async () => {
    wa.hasWaHint.mockReturnValue(true)
    wa.loadWaSession.mockResolvedValue(null)
    const { result } = renderHook(() => useOtpVerification('S2', cfg, 'B'))
    await waitFor(() => expect(result.current.restoring).toBe(false))
    expect(result.current.status).toBe('idle')
    expect(result.current.verified).toBeNull()
  })

  it('does not ask without the hint, or when an OTP verification is already stored', () => {
    wa.hasWaHint.mockReturnValue(false)
    renderHook(() => useOtpVerification('S3', cfg, 'B'))
    wa.hasWaHint.mockReturnValue(true)
    setVerified('S4', { phone: PHONE, token: tok(Math.floor(Date.now() / 1000) + 600) })
    const { result } = renderHook(() => useOtpVerification('S4', cfg, 'B'))
    expect(wa.loadWaSession).not.toHaveBeenCalled()
    expect(result.current.restoring).toBe(false)
    expect(result.current.status).toBe('verified')
  })
})
