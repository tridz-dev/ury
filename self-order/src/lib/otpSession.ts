import { sha256Hex } from './sha256'

/** Loyalty summary the server returns with a verified phone when it has one. */
export interface MemberSummary {
  balance?: number | null
  tier?: string | null
  tier_label?: string | null
  display_name?: string | null
}

export interface VerifiedPhone {
  token: string
  phone: string
  member?: MemberSummary | null
  /** 'wa': adopted from a one-tap WhatsApp link session rather than typed with a code. */
  via?: 'wa'
  /** Display name the link session carries (checkout prefill when there is no member summary). */
  name?: string | null
}

const PREFIX = 'ury_order_otp:'
// In memory first, so a blocked sessionStorage still keeps the token for this page.
const memory = new Map<string, VerifiedPhone>()

function key(session: string) {
  return PREFIX + sha256Hex(session)
}

/** Expiry of a signed token in ms, read from its payload (only the server checks the signature). */
export function tokenExpiry(token: string): number | null {
  try {
    const body = token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')
    const json = JSON.parse(atob(body + '='.repeat((4 - (body.length % 4)) % 4)))
    return typeof json.exp === 'number' ? json.exp * 1000 : null
  } catch {
    return null
  }
}

export function isExpired(token: string, now = Date.now()): boolean {
  const exp = tokenExpiry(token)
  return exp !== null && exp <= now
}

/** The verified phone for this ordering session, or null when none or its token has run out. */
export function getVerified(session: string): VerifiedPhone | null {
  let v = memory.get(key(session)) ?? null
  if (!v) {
    try {
      const raw = sessionStorage.getItem(key(session))
      if (raw) {
        const parsed = JSON.parse(raw) as VerifiedPhone
        if (parsed && typeof parsed.token === 'string' && typeof parsed.phone === 'string') v = parsed
      }
    } catch {
      v = null
    }
  }
  if (v && isExpired(v.token)) {
    clearVerified(session)
    return null
  }
  return v
}

export function setVerified(session: string, v: VerifiedPhone) {
  memory.set(key(session), v)
  try {
    sessionStorage.setItem(key(session), JSON.stringify(v))
  } catch {
    // the memory copy still serves this page
  }
}

export function clearVerified(session: string) {
  memory.delete(key(session))
  try {
    sessionStorage.removeItem(key(session))
  } catch {
    // nothing stored
  }
}
