/** Member identification input accepted by the kiosk (identity.v1 §4). */
export type IdentifyRequest =
  | { card_token: string }
  | { phone_token: string }
  | { phone: string; otp: string }

export interface IdentifiedMember {
  member_ref: string
  tier?: string
  display_name: string
  phone_masked?: string
}

/** Port the kiosk talks to; the host wires it to `member.identify` / OTP endpoints. */
export interface KioskMemberApi {
  requestOtp(phone: string): Promise<void>
  identify(request: IdentifyRequest): Promise<IdentifiedMember>
}

const CARD_PREFIX = 'usq1:loyalty:card:'
const PHONE_PREFIX = 'usq1:order:phone:'
const TOKEN_RE = /^[A-Za-z0-9._~-]{8,512}$/

/** Parses a scanned QR payload into an identify request, or null when it is not a member code. */
export function parseMemberQr(raw: string): IdentifyRequest | null {
  const value = raw.trim()
  if (value.startsWith(CARD_PREFIX)) {
    const token = value.slice(CARD_PREFIX.length)
    return token.startsWith('ct_') && TOKEN_RE.test(token) ? { card_token: token } : null
  }
  if (value.startsWith(PHONE_PREFIX)) {
    const token = value.slice(PHONE_PREFIX.length)
    return TOKEN_RE.test(token) ? { phone_token: token } : null
  }
  return null
}

/** Normalises a typed mobile number to E.164-ish `+<digits>`; null when implausible. */
export function normalisePhone(raw: string, defaultCountryCode = '971'): string | null {
  const digits = raw.replace(/[\s()-]/g, '')
  if (/^\+\d{8,15}$/.test(digits)) return digits
  if (/^00\d{8,15}$/.test(digits)) return `+${digits.slice(2)}`
  if (/^0\d{8,10}$/.test(digits)) return `+${defaultCountryCode}${digits.slice(1)}`
  return null
}

/** Table tent numbers are 1..999. */
export function parseTent(raw: string): string | null {
  const value = raw.trim()
  return /^[1-9]\d{0,2}$/.test(value) ? value : null
}
