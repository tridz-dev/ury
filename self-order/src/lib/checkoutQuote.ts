/**
 * Checkout quote (contract ordering.v1, cart.quote extension; see
 * CHECKOUT_SPEC section 5.1). The server derives every money line: fees,
 * tax, packaging, tip, discounts, points and savings. This page only sends
 * choices (mode, address, slot, benefits, tip, notes) and shows what comes
 * back. Money is a decimal string from the server, never computed here.
 *
 * Endpoint names come from the portal context (`portal.checkout.endpoints`),
 * like the OTP and payment steps; without them the checkout falls back to the
 * menu-price preview and hides the sections that need the quote.
 */
import { call } from '@ury/core'
import { formatMoney } from './cartLine'

export interface CheckoutEndpoints {
  quote: string
  slots?: string | null
}

/** Server configuration for the checkout page (all limits come from here). */
export interface CheckoutConfig {
  endpoints: CheckoutEndpoints
  /** Max length of the order note; notes hidden when 0 or absent. */
  notes_max_length?: number
  /** Terms page; the legal line is hidden when unset. */
  legal_url?: string | null
  /** Contactless switch for delivery orders. */
  contactless_enabled?: boolean
  /** Display name of the online provider (the mock in test). */
  provider_label?: string | null
}

export interface QuoteBenefitsRequest {
  coupon_code?: string
  reward_id?: string
  points?: number
}

export type TipChoice = { kind: 'percent' | 'amount'; value: string } | { kind: 'none' }

export interface QuoteRequest {
  service_mode: string
  items: { item: string; qty: number; variant?: string; addons?: string[] }[]
  area?: string
  address_id?: string
  scheduled_for?: string | null
  benefits?: QuoteBenefitsRequest
  tip?: TipChoice
  notes?: string
  /** Proof of a verified phone; benefits are only quoted for an identified member. */
  otp_token?: string
  phone?: string
}

export interface QuoteCharge {
  code: 'delivery' | 'packaging' | 'tax' | 'service' | 'tip' | string
  label: string
  amount: string
}

export interface QuoteDiscount {
  source: 'coupon' | 'reward' | 'points' | string
  ref: string
  label: string
  amount: string
}

export interface QuoteBenefitApplied {
  kind: 'coupon' | 'reward' | 'points' | string
  ref: string
  label: string
  amount: string
  status: 'ok' | 'invalid'
  reason?: string
}

export interface QuoteBenefitAvailable {
  kind: 'coupon' | 'reward'
  ref: string
  title: string
  condition?: string
  savings?: string
  eligible: boolean
  reason?: string
}

export interface QuotePoints {
  balance: number
  step: number
  max_for_cart: number
  value_per_step: string
  applied: number
  applied_value: string
}

export interface QuoteSlot {
  start: string
  end: string
  label: string
  available: boolean
}

export interface QuoteResponse {
  quote_id: string
  expires_at?: string
  currency: string
  lines?: { item: string; item_name: string; qty: number; amount: string; options?: string[] }[]
  subtotal: string
  charges: QuoteCharge[]
  discounts: QuoteDiscount[]
  savings: string
  total: string
  min_order: { amount: string; short_by: string } | null
  delivery: { in_area: boolean; fee: string; eta_seconds?: number } | null
  tip_options: { presets: { kind: 'percent' | 'amount'; value: string; label: string }[]; custom_max?: string } | null
  benefits: {
    applied: QuoteBenefitApplied[]
    available: QuoteBenefitAvailable[]
    points: QuotePoints | null
  } | null
  rewards_preview?: { points_estimate?: number } | null
  asap_eta_seconds?: number | null
  slots?: { scheduling: boolean; slots: QuoteSlot[] } | null
}

export async function fetchQuote(endpoint: string, session: string, request: QuoteRequest): Promise<QuoteResponse> {
  const response = await call.post<{ message: QuoteResponse }>(endpoint, {
    session,
    quote: JSON.stringify(request),
  })
  return response.message
}

/** Formats a server decimal string like the rest of the page (cart, status); the value is not changed. */
export function formatAmount(amount: string | number | null | undefined, currency?: string | null): string {
  const n = typeof amount === 'number' ? amount : Number(amount ?? 0)
  if (!Number.isFinite(n)) return String(amount ?? '')
  return formatMoney(n, currency)
}

export function isPositive(amount: string | null | undefined): boolean {
  return Number(amount ?? 0) > 0
}
