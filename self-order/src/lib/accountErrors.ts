import { parseFrappeError } from '@ury/core'
import { isVerificationError } from './otp'

export type AccountErrorKind = 'auth' | 'network' | 'rate-limited' | 'refused' | 'unavailable'

export interface AccountError {
  kind: AccountErrorKind
  /** Generic customer text; the server's own wording is never shown. */
  message: string
}

const TEXT = {
  auth: 'Your phone verification has expired. Please verify again.',
  network: 'Connection problem. Check your network and try again.',
  rate: 'Too many requests. Please wait a minute and try again.',
  refused: 'This could not be done online. Please ask our team for help.',
  generic: 'Something went wrong. Please try again in a moment.',
} as const

function statusOf(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined
  const e = err as Record<string, unknown>
  const s = e.httpStatus ?? e.status ?? (e.response as Record<string, unknown> | undefined)?.status
  return typeof s === 'number' ? s : undefined
}

/** Map a failed account call to a kind and generic customer text. */
export function mapAccountError(err: unknown): AccountError {
  const status = statusOf(err)
  const lower = parseFrappeError(err, '').toLowerCase()
  if (status === 403 || isVerificationError(err)) return { kind: 'auth', message: TEXT.auth }
  if (status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return { kind: 'rate-limited', message: TEXT.rate }
  }
  if (
    err instanceof TypeError ||
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    return { kind: 'network', message: TEXT.network }
  }
  if (status === 417) return { kind: 'refused', message: TEXT.refused }
  return { kind: 'unavailable', message: TEXT.generic }
}
