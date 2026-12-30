/**
 * Captain loyalty member lookup. Optional: Serve shows "Attach loyalty member" only when URY Loyalty Settings
 * enables loyalty (`frappe.boot.ury_pos_loyalty`; `method_root` defaults to the provider-neutral `ury.loyalty.api`).
 * Same contract as the POS panel: `<root>.lookup(phone)` ->
 * `{found, customer, member_id, name, tier_name, has_points}`. No balance is ever requested or shown.
 * The tier badge shows only when the provider has tiers (capabilities.tiers; an older server without capabilities
 * keeps it).
 */
import { call } from '@ury/core'

export const DEFAULT_LOYALTY_ROOT = 'ury.loyalty.api'

export interface LoyaltyMemberInfo {
  found: boolean
  customer?: string | null
  member_id?: string | null
  name?: string | null
  tier_name?: string | null
  has_points?: boolean
}

export type LoyaltyLookupFailure = 'invalid_phone' | 'rate_limited' | 'unavailable'

export class LoyaltyLookupError extends Error {
  constructor(public kind: LoyaltyLookupFailure, message = '') {
    super(message)
  }
}

export function loyaltyConfig(): { root: string; tiers: boolean } | null {
  const boot = (window as unknown as { frappe?: { boot?: { ury_pos_loyalty?: unknown } } }).frappe?.boot
  const cfg = boot?.ury_pos_loyalty
  if (!cfg) return null
  const root = (cfg as { method_root?: unknown }).method_root
  const caps = (cfg as { capabilities?: { tiers?: unknown } }).capabilities
  return {
    root: typeof root === 'string' && /^[\w.]+$/.test(root) ? root : DEFAULT_LOYALTY_ROOT,
    tiers: caps ? Boolean(caps.tiers) : true,
  }
}

/** Display name for a tier: the server's tier_name only (codes are never parsed here); null when the provider has
 * no tiers. */
export function tierLabel(m: Pick<LoyaltyMemberInfo, 'tier_name'>): string | null {
  if (loyaltyConfig()?.tiers === false) return null
  return m.tier_name?.trim() || null
}

function failureKind(err: unknown): LoyaltyLookupFailure {
  const e = err as {
    code?: string
    error?: { code?: string; message?: string } | string
    message?: string
    exc_type?: string
    _server_messages?: string
  }
  const explicit = (typeof e?.error === 'object' ? e.error?.code : undefined) || e?.code || e?.exc_type
  const code = String(explicit || '').toUpperCase()
  if (code === 'INVALID_PHONE') return 'invalid_phone'
  if (code === 'RATE_LIMITED') return 'rate_limited'
  const text = [typeof e?.error === 'string' ? e.error : e?.error?.message, e?.message, e?._server_messages]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return /invalid.*(phone|mobile|number)/.test(text) ? 'invalid_phone' : 'unavailable'
}

export async function lookupLoyaltyMember(phone: string): Promise<LoyaltyMemberInfo> {
  const root = loyaltyConfig()?.root ?? DEFAULT_LOYALTY_ROOT
  let body: (LoyaltyMemberInfo & { ok?: boolean; error?: unknown }) | undefined
  try {
    const res = (await call.post(`${root}.lookup`, { phone })) as { message?: typeof body }
    body = res?.message
  } catch (err) {
    throw new LoyaltyLookupError(failureKind(err))
  }
  if (!body || body.error || body.ok === false) {
    throw new LoyaltyLookupError(failureKind(body ?? {}))
  }
  return body
}
