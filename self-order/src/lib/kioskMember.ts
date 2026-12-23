import type { IdentifiedMember, IdentifyRequest, KioskMemberApi } from '../kiosk/memberCode'

const IDENTIFY = '/api/method/urysquare.api.v1.member.identify'
const OTP_REQUEST = '/api/method/urysquare.api.v1.auth_otp.otp_request'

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

async function post<T>(url: string, body: unknown, fetchImpl: typeof fetch): Promise<T> {
  const res = await fetchImpl(url, { method: 'POST', headers: deviceHeaders(), body: JSON.stringify(body), credentials: 'same-origin' })
  const data = (await res.json().catch(() => ({}))) as { message?: T; error?: { message?: string } } & T
  if (!res.ok || data?.error) throw new Error(data?.error?.message || 'Could not reach the loyalty service')
  return (data?.message ?? data) as T
}

/** Kiosk member port over urysquare `member.identify` (identity.v1), authenticated as the enrolled device. */
export function kioskMemberApi(fetchImpl: typeof fetch = (...a) => fetch(...a)): KioskMemberApi {
  return {
    async requestOtp(phone: string) {
      await post(OTP_REQUEST, { phone }, fetchImpl)
    },
    identify(request: IdentifyRequest) {
      return post<IdentifiedMember>(IDENTIFY, request, fetchImpl)
    },
  }
}
