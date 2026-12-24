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

/** Text before the token in each kind of member QR, as the lookup app defines it. */
export interface MemberQrPrefixes {
  card?: string | null
  phone?: string | null
}

/** Port the kiosk talks to; the host wires it to the methods of the member lookup app. */
export interface KioskMemberApi {
  /** Absent: no lookup by phone. */
  requestOtp?(phone: string): Promise<void>
  /** Absent: no lookup by QR. */
  qr?: MemberQrPrefixes
  identify(request: IdentifyRequest): Promise<IdentifiedMember>
}

const TOKEN_RE = /^[A-Za-z0-9._~-]{8,512}$/

/** Parses a scanned QR payload into an identify request, or null when it is not a member code. */
export function parseMemberQr(raw: string, { card, phone }: MemberQrPrefixes): IdentifyRequest | null {
  const value = raw.trim()
  if (card && value.startsWith(card)) {
    const token = value.slice(card.length)
    return TOKEN_RE.test(token) ? { card_token: token } : null
  }
  if (phone && value.startsWith(phone)) {
    const token = value.slice(phone.length)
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
