import { call } from '@ury/core'
import type { PortalOtp } from './api'

interface Envelope<T> {
  message: T
}

type Account = NonNullable<PortalOtp['account']>

/**
 * Calls for a verified phone: order history, saved addresses, cancel. Each
 * sends the phone and the otp_token; the endpoint names come from the portal
 * context, so this page does not depend on the app that serves them.
 */
async function run<T>(otp: PortalOtp, name: keyof Account, params: Record<string, unknown>): Promise<T> {
  const method = otp.account?.[name]
  if (!method) throw new Error('Not available')
  const res = await call.post<Envelope<T>>(method, params)
  return res.message
}

export const listMyOrders = <T = unknown>(otp: PortalOtp, phone: string, otpToken: string) =>
  run<T>(otp, 'orders', { phone, otp_token: otpToken })

export const listAddresses = <T = unknown>(otp: PortalOtp, phone: string, otpToken: string) =>
  run<T>(otp, 'addresses', { phone, otp_token: otpToken })

export const saveAddress = <T = unknown>(
  otp: PortalOtp,
  phone: string,
  otpToken: string,
  address: Record<string, unknown> & { address: string },
) => run<T>(otp, 'save_address', { phone, otp_token: otpToken, ...address })

export const deleteAddress = <T = unknown>(otp: PortalOtp, phone: string, otpToken: string, name: string) =>
  run<T>(otp, 'delete_address', { phone, otp_token: otpToken, name })

/** Cancel one of the verified phone's own orders through the account endpoint. */
export const cancelMyOrder = <T = unknown>(otp: PortalOtp, phone: string, otpToken: string, order: string) =>
  run<T>(otp, 'cancel', { phone, otp_token: otpToken, order })

/** A cart for ordering the same again: still-available lines and the names that are not. */
export const reorderPayload = <T = unknown>(otp: PortalOtp, phone: string, otpToken: string, order: string) =>
  run<T>(otp, 'reorder', { phone, otp_token: otpToken, order })
