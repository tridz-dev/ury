import { useCallback, useEffect, useRef, useState } from 'react'
import type { PortalOtp } from '../lib/api'
import { mapOtpError, requestOtp, verifyOtp } from '../lib/otp'
import { clearVerified, getVerified, setVerified, tokenExpiry, type MemberSummary } from '../lib/otpSession'
import { hasWaHint, loadWaSession } from '../lib/waLink'

export type VerifyStatus = 'idle' | 'sending' | 'code' | 'checking' | 'verified' | 'locked' | 'expired'

export interface VerificationController {
  enabled: boolean
  /** The server refuses an order with a phone until it is verified. */
  required: boolean
  codeLength: number
  status: VerifyStatus
  /** Generic customer text for the last failure, or null. */
  error: string | null
  /** Seconds until a new code may be requested; 0 when allowed now. */
  secondsLeft: number
  verified: { phone: string; member?: MemberSummary | null; via?: 'wa'; name?: string | null } | null
  /** A one-tap WhatsApp link session is being read: show neither the signed-out nor the signed-in UI yet. */
  restoring?: boolean
  /** Token for this phone when it is verified now, else null. */
  tokenFor: (phone: string | null) => string | null
  sendCode: (phone: string) => Promise<void>
  submitCode: (phone: string, code: string) => Promise<void>
  /** Back to the start, e.g. when the typed phone changed. */
  reset: () => void
  /** The server said the phone is not verified (token ran out): forget it and ask again. */
  expire: () => void
}

const DEFAULT_RESEND = 30
const DEFAULT_ATTEMPTS = 5
const DEFAULT_LENGTH = 6
const RATE_LIMIT_WAIT = 60

export function useOtpVerification(
  session: string | null,
  otp: PortalOtp | undefined,
  branch: string | null,
): VerificationController {
  const enabled = !!otp?.enabled && !!session
  const codeLength = otp?.code_length ?? DEFAULT_LENGTH
  const maxAttempts = otp?.max_attempts ?? DEFAULT_ATTEMPTS
  const initial = enabled && session ? getVerified(session) : null
  const [verified, setVerifiedState] = useState(initial)
  const [status, setStatus] = useState<VerifyStatus>(initial ? 'verified' : 'idle')
  const [error, setError] = useState<string | null>(null)
  const [resendAt, setResendAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [restoring, setRestoring] = useState(() => enabled && !initial && hasWaHint())
  const challenge = useRef<{ id: string; phone: string; attempts: number } | null>(null)
  const busy = useRef(false)

  const secondsLeft = Math.max(0, Math.ceil((resendAt - now) / 1000))

  // The session is not known on the first render of a full page load (the status page): pick up the
  // stored verification once it is, so the account entry points survive the load.
  useEffect(() => {
    if (!enabled || !session) return
    const stored = getVerified(session)
    if (!stored) return
    setVerifiedState((prev) => prev ?? stored)
    setStatus((s) => (s === 'idle' ? 'verified' : s))
  }, [enabled, session])

  // A one-tap WhatsApp link (urysquare /w/<token>) left a limited session: adopt it like a verify_otp result.
  useEffect(() => {
    if (!enabled || !session || getVerified(session) || !hasWaHint()) {
      setRestoring(false)
      return
    }
    let live = true
    setRestoring(true)
    loadWaSession().then((v) => {
      if (!live) return
      if (v && !getVerified(session)) {
        setVerified(session, v)
        setVerifiedState((prev) => prev ?? v)
        setStatus((s) => (s === 'idle' || s === 'expired' ? 'verified' : s))
      }
      setRestoring(false)
    })
    return () => {
      live = false
    }
  }, [enabled, session])

  // Tick only while a countdown is running.
  useEffect(() => {
    if (resendAt <= Date.now()) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [resendAt])

  const expire = useCallback(() => {
    if (session) clearVerified(session)
    challenge.current = null
    setVerifiedState(null)
    setStatus('expired')
    setError('Your phone verification has expired. Please verify again.')
  }, [session])

  // A token runs out on its own: re-prompt when it does.
  useEffect(() => {
    if (!verified) return
    const exp = tokenExpiry(verified.token)
    if (exp === null) return
    const t = setTimeout(expire, Math.max(0, exp - Date.now()))
    return () => clearTimeout(t)
  }, [verified, expire])

  const reset = useCallback(() => {
    challenge.current = null
    setStatus(verified ? 'verified' : 'idle')
    setError(null)
  }, [verified])

  const sendCode = useCallback(
    async (phone: string) => {
      if (!enabled || !otp || busy.current) return
      busy.current = true
      const before = status
      setStatus('sending')
      setError(null)
      try {
        const res = await requestOtp(otp, phone, branch)
        if (!res || !res.challenge) throw new Error('no challenge')
        challenge.current = { id: res.challenge, phone, attempts: 0 }
        setNow(Date.now())
        setResendAt(Date.now() + (res.resend_in ?? otp.resend_seconds ?? DEFAULT_RESEND) * 1000)
        setStatus('code')
      } catch (err) {
        const mapped = mapOtpError(err, 'request')
        if (mapped.kind === 'rate-limited') {
          setNow(Date.now())
          setResendAt(Date.now() + RATE_LIMIT_WAIT * 1000)
        }
        setError(mapped.message)
        setStatus(before === 'code' || before === 'locked' ? before : 'idle')
      } finally {
        busy.current = false
      }
    },
    [enabled, otp, branch, status],
  )

  const submitCode = useCallback(
    async (phone: string, code: string) => {
      const ch = challenge.current
      if (!enabled || !otp || !session || !ch || busy.current) return
      if (ch.phone !== phone) {
        setError('The phone number changed. Please request a new code.')
        return
      }
      if (!new RegExp(`^\\d{${codeLength}}$`).test(code)) {
        setError(`Enter the ${codeLength}-digit code.`)
        return
      }
      busy.current = true
      setStatus('checking')
      setError(null)
      try {
        const res = await verifyOtp(otp, phone, code, ch.id)
        if (!res || !res.token) throw new Error('no token')
        const v = { token: res.token, phone: res.phone || phone, member: res.member ?? null }
        setVerified(session, v)
        setVerifiedState(v)
        challenge.current = null
        setStatus('verified')
      } catch (err) {
        const mapped = mapOtpError(err, 'verify')
        if (mapped.kind === 'invalid') {
          ch.attempts += 1
          if (ch.attempts >= maxAttempts) {
            challenge.current = null
            setStatus('locked')
            setError('Too many incorrect codes. Request a new code to try again.')
            return
          }
        }
        if (mapped.kind === 'rate-limited') {
          setNow(Date.now())
          setResendAt(Date.now() + RATE_LIMIT_WAIT * 1000)
        }
        setError(mapped.message)
        setStatus('code')
      } finally {
        busy.current = false
      }
    },
    [enabled, otp, session, codeLength, maxAttempts],
  )

  const tokenFor = useCallback(
    (phone: string | null) => (verified && phone && verified.phone === phone ? verified.token : null),
    [verified],
  )

  return {
    enabled,
    required: !!otp?.required,
    codeLength,
    status,
    error,
    secondsLeft,
    verified,
    restoring,
    tokenFor,
    sendCode,
    submitCode,
    reset,
    expire,
  }
}
