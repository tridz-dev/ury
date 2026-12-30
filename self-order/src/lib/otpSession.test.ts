import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearVerified, getVerified, isExpired, setVerified, tokenExpiry } from './otpSession'

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const token = (expSeconds: number) => `${b64({ p: '+971550000001', b: 'x', exp: expSeconds })}.sig`

describe('otpSession', () => {
  beforeEach(() => sessionStorage.clear())

  it('reads the expiry from the token payload', () => {
    expect(tokenExpiry(token(2000))).toBe(2_000_000)
    expect(tokenExpiry('garbage')).toBeNull()
    expect(isExpired(token(2000), 2_000_001)).toBe(true)
    expect(isExpired(token(2000), 1_999_000)).toBe(false)
  })

  it('keeps the token per session in sessionStorage, not under the raw session id', () => {
    const t = token(Math.floor(Date.now() / 1000) + 600)
    setVerified('SESSION-A', { token: t, phone: '+971550000001', member: { balance: 5 } })
    expect(getVerified('SESSION-A')?.member?.balance).toBe(5)
    expect(getVerified('SESSION-B')).toBeNull()
    const keys = Object.keys(sessionStorage)
    expect(keys).toHaveLength(1)
    expect(keys[0]).not.toContain('SESSION-A')
    clearVerified('SESSION-A')
    expect(getVerified('SESSION-A')).toBeNull()
  })

  it('drops an expired token', () => {
    setVerified('S', { token: token(1), phone: '+971550000001' })
    expect(getVerified('S')).toBeNull()
    expect(sessionStorage.length).toBe(0)
  })

  it('still serves the token from memory when sessionStorage is blocked', () => {
    const t = token(Math.floor(Date.now() / 1000) + 600)
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    setVerified('MEM', { token: t, phone: '+971550000001' })
    expect(getVerified('MEM')?.token).toBe(t)
    spy.mockRestore()
  })
})
