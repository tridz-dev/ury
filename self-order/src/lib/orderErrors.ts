import { parseFrappeError } from '@ury/core'
import { pageLocale, translate } from '../i18n'

export type OrderErrorKind =
  | 'rate-limited'
  | 'session-expired'
  | 'verification'
  | 'network'
  | 'unavailable'
  | 'server-message'

export interface OrderError {
  kind: OrderErrorKind
  /** Text safe to show a customer. */
  message: string
  /** True when trying again later may work without changing the order. */
  retryable: boolean
}

const GENERIC = 'We could not place your order. Please try again, or contact the restaurant.'

export function statusOf(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined
  const e = err as Record<string, unknown>
  const status = e.httpStatus ?? e.status ?? (e.response as Record<string, unknown> | undefined)?.status
  return typeof status === 'number' ? status : undefined
}

/** The server ended this session for lack of activity. A closed one (paid, taken over) has another code. */
export function isSessionExpired(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as Record<string, unknown>).error_code === 'SESSION_EXPIRED'
}

/** The order was paid, cancelled or taken over: this session takes nothing more. */
export function isSessionClosed(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as Record<string, unknown>).error_code === 'SESSION_CLOSED'
}

const BILL_REFUSALS = ['NO_ACTIVE_ORDER', 'TABLE_SCAN_AGAIN', 'TABLE_SEVERAL_BILLS', 'TABLE_BILL_PRINTED'] as const

/** Why the bill could not be asked for, in the language of the page. */
export function billRefusal(err: unknown): string {
  if (err instanceof Error) return err.message
  const code = BILL_REFUSALS.find((known) => known === (err as Record<string, unknown> | null)?.error_code)
  if (code) return translate(pageLocale(), `ordering.bill.${code}`)
  return parseFrappeError(err, '') || translate(pageLocale(), 'ordering.bill.failed')
}

/**
 * A refusal can arrive after framework notes (for example "Note: Changed
 * customer name to ..."). Show only the last real message.
 */
function primaryMessage(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const real = lines.filter((l) => !/^note:/i.test(l))
  const pick = real.length > 0 ? real : lines
  return pick.length > 0 ? pick[pick.length - 1] : ''
}

/**
 * Map whatever a failed order call threw to something a customer can read.
 * The server's own refusal texts (below minimum, store closed, hook messages)
 * are written for customers and pass through; stack traces, internal errors
 * and rate limits are replaced.
 */
export function mapOrderError(err: unknown): OrderError {
  const status = statusOf(err)
  const raw = primaryMessage(parseFrappeError(err, ''))
  const lower = raw.toLowerCase()

  if (status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      kind: 'rate-limited',
      message: 'Too many orders in a short time. Please wait a minute and try again.',
      retryable: true,
    }
  }
  if (/verify your (mobile|phone)/.test(lower)) {
    return {
      kind: 'verification',
      message: 'Please verify your phone number to place this order.',
      retryable: false,
    }
  }
  if (
    err instanceof TypeError ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error')
  ) {
    return { kind: 'network', message: 'Connection problem. Check your network and try again.', retryable: true }
  }
  if (isSessionExpired(err) || lower.includes('session') && (lower.includes('expired') || lower.includes('invalid') || lower.includes('not found'))) {
    return {
      kind: 'session-expired',
      message: 'Your ordering session has ended. Please reload the page to start again.',
      retryable: false,
    }
  }
  const technical =
    !raw ||
    raw.length > 240 ||
    /traceback|frappe\.|\.py\b|exception|sql|error while placing order|failed to create kitchen/i.test(raw)
  if (technical) return { kind: 'unavailable', message: GENERIC, retryable: true }

  return { kind: 'server-message', message: raw, retryable: false }
}
