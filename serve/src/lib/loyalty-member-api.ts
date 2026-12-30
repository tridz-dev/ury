/**
 * Captain loyalty member lookup. Optional: Serve shows "Attach loyalty member" only when an installed
 * app sets `frappe.boot.ury_pos_loyalty` (truthy; `{ method_root: "<dotted.module>" }` overrides the path).
 * Same contract as the POS panel: `<root>.lookup(phone)` ->
 * `{found, customer, member_id, name, tier, tier_name, has_points}`. No balance is ever requested or shown.
 */
import { call } from '@ury/core'

export const DEFAULT_LOYALTY_ROOT = 'urysquare.api.v1.pos_loyalty'

export interface LoyaltyMemberInfo {
  found: boolean
  customer?: string | null
  member_id?: string | null
  name?: string | null
  tier?: string | null
  tier_name?: string | null
  has_points?: boolean
}

export type LoyaltyLookupFailure = 'invalid_phone' | 'rate_limited' | 'unavailable'

export class LoyaltyLookupError extends Error {
  constructor(public kind: LoyaltyLookupFailure, message = '') {
    super(message)
  }
}

export function loyaltyConfig(): { root: string } | null {
  const boot = (window as unknown as { frappe?: { boot?: { ury_pos_loyalty?: unknown } } }).frappe?.boot
  const cfg = boot?.ury_pos_loyalty
  if (!cfg) return null
  const root = (cfg as { method_root?: unknown }).method_root
  return { root: typeof root === 'string' && /^[\w.]+$/.test(root) ? root : DEFAULT_LOYALTY_ROOT }
}

/** Display name for a tier: the engine's tier_name, else the code after its last "-" made readable, the same rule as the
 * server and the POS ("URYSQ-SILVER" -> "Silver", "URYSQ-GOLD_PLUS" -> "Gold Plus"). */
export function tierLabel(m: Pick<LoyaltyMemberInfo, 'tier' | 'tier_name'>): string | null {
  const name = m.tier_name?.trim()
  if (name) return name
  const code = m.tier?.trim()
  if (!code) return null
  const last = code.split('-').pop() || ''
  return (
    last
      .replace(/_+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/\b\p{L}/gu, (c) => c.toUpperCase()) || null
  )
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
