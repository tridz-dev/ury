import type { IdentifiedMember, IdentifyRequest, KioskMemberApi } from '../kiosk/memberCode'
import type { MemberLookup } from './api'

const METHOD_NAME = /^[\w.]+$/

function deviceHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
  try {
    const id = localStorage.getItem('ury_device_id')
    const credential = localStorage.getItem('ury_device_credential')
    if (id && credential) {
      headers['X-Device-Id'] = id
      headers['X-Device-Credential'] = credential
    }
  } catch {
    // no storage: the call goes out unauthenticated and the server refuses it
  }
  return headers
}

async function post<T>(method: string, body: unknown, fetchImpl: typeof fetch): Promise<T> {
  const res = await fetchImpl(`/api/method/${method}`, { method: 'POST', headers: deviceHeaders(), body: JSON.stringify(body), credentials: 'same-origin' })
  const data = (await res.json().catch(() => ({}))) as { message?: T; error?: { message?: string } } & T
  if (!res.ok || data?.error) throw new Error(data?.error?.message || 'Could not reach the loyalty service')
  return (data?.message ?? data) as T
}

/**
 * Kiosk member port over the methods an installed app names in `portal.member`,
 * authenticated as the enrolled device. Null when no app provides a usable lookup.
 */
export function kioskMemberApi(
  config: MemberLookup | null | undefined,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): KioskMemberApi | null {
  if (!config || !METHOD_NAME.test(config.identify ?? '')) return null
  const { identify, otp_request: otpRequest, card_qr_prefix: card, phone_qr_prefix: phone } = config
  const byPhone = !!otpRequest && METHOD_NAME.test(otpRequest)
  if (!byPhone && !card && !phone) return null
  return {
    ...(byPhone ? { requestOtp: async (value: string) => void (await post(otpRequest, { phone: value }, fetchImpl)) } : {}),
    ...(card || phone ? { qr: { card, phone } } : {}),
    identify: (request: IdentifyRequest) => post<IdentifiedMember>(identify, request, fetchImpl),
  }
}
