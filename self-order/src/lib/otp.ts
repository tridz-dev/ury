import { call, parseFrappeError } from '@ury/core'
import type { PortalOtp } from './api'
import type { MemberSummary } from './otpSession'

interface Envelope<T> {
  message: T
}

export interface OtpChallenge {
  challenge: string
  expires_in?: number
  resend_in?: number
}

export interface OtpVerified {
  token: string
  phone: string
  member?: MemberSummary | null
}

export type OtpErrorKind = 'invalid' | 'rate-limited' | 'network' | 'unavailable'

export interface OtpError {
  kind: OtpErrorKind
  /** Generic customer text; the server's own wording is never shown. */
  message: string
}

const TEXT = {
  send: 'We could not send a code right now. Please try again shortly.',
  invalid: 'That code is incorrect or has expired.',
  rate: 'Too many attempts. Please wait a minute and try again.',
  network: 'Connection problem. Check your network and try again.',
} as const

function statusOf(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined
  const e = err as Record<string, unknown>
  const s = e.httpStatus ?? e.status ?? (e.response as Record<string, unknown> | undefined)?.status
  return typeof s === 'number' ? s : undefined
}

export function mapOtpError(err: unknown, step: 'request' | 'verify'): OtpError {
  const status = statusOf(err)
  const lower = parseFrappeError(err, '').toLowerCase()
  if (status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return { kind: 'rate-limited', message: TEXT.rate }
  }
  if (err instanceof TypeError || lower.includes('failed to fetch') || lower.includes('network')) {
    return { kind: 'network', message: TEXT.network }
  }
  return step === 'verify' ? { kind: 'invalid', message: TEXT.invalid } : { kind: 'unavailable', message: TEXT.send }
}

/** True when a failed call says the phone is not (or no longer) verified, so the page should ask again. */
export function isVerificationError(err: unknown): boolean {
  return /verify your (mobile|phone)/.test(parseFrappeError(err, '').toLowerCase())
}

export async function requestOtp(otp: PortalOtp, phone: string, branch?: string | null): Promise<OtpChallenge> {
  const res = await call.post<Envelope<OtpChallenge>>(otp.request, { phone, ...(branch ? { branch } : {}) })
  return res.message
}

export async function verifyOtp(otp: PortalOtp, phone: string, code: string, challenge: string): Promise<OtpVerified> {
  const res = await call.post<Envelope<OtpVerified>>(otp.verify, { phone, code, challenge })
  return res.message
}
