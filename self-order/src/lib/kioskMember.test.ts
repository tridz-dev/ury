import { describe, expect, it, vi } from 'vitest'
import { kioskMemberApi } from './kioskMember'

const reply = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))

describe('kioskMemberApi', () => {
  it('is null unless an app names a usable lookup', () => {
    expect(kioskMemberApi(undefined)).toBeNull()
    expect(kioskMemberApi(null)).toBeNull()
    expect(kioskMemberApi({ identify: 'member_app.identify' })).toBeNull()
    expect(kioskMemberApi({ identify: '../login', otp_request: 'member_app.send_code' })).toBeNull()
  })

  it('calls the methods the app names', async () => {
    const fetchImpl = reply({ message: { member_ref: 'M1', display_name: 'Asha' } })
    const api = kioskMemberApi({ identify: 'member_app.identify', otp_request: 'member_app.send_code' }, fetchImpl)!
    await api.requestOtp!('+15550100')
    expect(fetchImpl).toHaveBeenLastCalledWith('/api/method/member_app.send_code', expect.objectContaining({ method: 'POST' }))
    await expect(api.identify({ phone: '+15550100', otp: '1234' })).resolves.toEqual({ member_ref: 'M1', display_name: 'Asha' })
    expect(fetchImpl).toHaveBeenLastCalledWith('/api/method/member_app.identify', expect.objectContaining({ method: 'POST' }))
    expect(api.qr).toBeUndefined()
  })
})
