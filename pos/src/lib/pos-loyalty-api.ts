/**
 * Cashier loyalty redemption. Optional: the POS shows the Loyalty action only when an installed app
 * sets `frappe.boot.ury_pos_loyalty` (truthy; `{ method_root: "<dotted.module>" }` overrides the API path).
 *
 * Contract (whitelisted POST methods under the method root, default `urysquare.api.v1.pos_loyalty`):
 *   lookup(phone)                          -> {found, customer, member_id, name, tier, tier_name, has_points}
 *   enrol(phone, name, consent=1)          -> {ok, member_id|null, customer, pending, already_member, tier_name}
 *   status(order)                          -> {applied, points, discount_amount, member_id, name, tier, tier_name, customer, hold_id, expires_at, phone}
 *   send_code(phone)                       -> {sent, channel, expires_in}
 *   verify_code(phone, code)               -> {ok, redeem_token, balance, point_value, currency, min_points, max_points, step}
 *                                             (accepts any live pos_redeem code: cashier-sent, app card or WhatsApp "Hi")
 *   apply_points(redeem_token, points, order) -> {ok, discount_amount, hold_id}   (order = POS Invoice name)
 *   remove_points(order)                   -> {ok}
 * make_invoice keeps a valid hold when extension_payload has no pos_loyalty key (dialog reopened); pos_loyalty: null drops it.
 * A refusal is either a thrown Frappe error or `{ok: false, error: {code, message}}`; see `loyaltyErrorCode`.
 */
import { call } from '@ury/core';

export const DEFAULT_LOYALTY_ROOT = 'urysquare.api.v1.pos_loyalty';

export interface LoyaltyMember {
  found: boolean;
  customer?: string | null;
  member_id?: string | null;
  name?: string | null;
  tier?: string | null;
  tier_name?: string | null;
  has_points?: boolean;
}

export interface LoyaltyEnrolled {
  ok: boolean;
  /** null while the membership is still being created (pending). */
  member_id: string | null;
  customer: string;
  pending?: boolean;
  already_member?: boolean;
  tier_name?: string | null;
}

export interface LoyaltyStatus {
  applied: boolean;
  points?: number | null;
  discount_amount?: number | null;
  member_id?: string | null;
  name?: string | null;
  tier?: string | null;
  tier_name?: string | null;
  customer?: string | null;
  hold_id?: string | null;
  expires_at?: string | null;
  /** Not applied: the phone of the member already on the bill (attached in Serve), to prefill the panel. */
  phone?: string | null;
}

export interface LoyaltyCodeSent {
  sent: boolean;
  channel?: string | null;
  expires_in?: number | null;
}

export interface LoyaltyWallet {
  ok: boolean;
  redeem_token: string;
  balance: number;
  point_value: number;
  currency?: string | null;
  min_points: number;
  max_points: number;
  /** Points are used in multiples of this (1 when absent). */
  step?: number | null;
}

export interface LoyaltyApplied {
  ok: boolean;
  discount_amount: number;
  hold_id: string;
}

export type LoyaltyErrorCode =
  | 'NOT_A_MEMBER'
  | 'WRONG_CODE'
  | 'ATTEMPTS_EXCEEDED'
  | 'CODE_EXPIRED'
  | 'RATE_LIMITED'
  | 'INSUFFICIENT_POINTS'
  | 'TOKEN_EXPIRED'
  | 'INVALID_PHONE'
  | 'INVALID_POINTS'
  | 'ORDER_CLOSED'
  | 'ORDER_NOT_FOUND'
  | 'SEND_FAILED'
  | 'LOYALTY_UNAVAILABLE'
  | 'CONSENT_REQUIRED'
  | 'OPTED_OUT'
  | 'WRONG_BRANCH'
  | 'UNKNOWN';

export class LoyaltyError extends Error {
  /** The engine's reason behind INSUFFICIENT_POINTS (BELOW_MINIMUM, REDEEM_CAP_EXCEEDED, ...), when given. */
  constructor(public code: LoyaltyErrorCode, message: string, public reason: string | null = null) {
    super(message);
  }
}

export function loyaltyConfig(): { root: string } | null {
  const boot = (window as unknown as { frappe?: { boot?: { ury_pos_loyalty?: unknown } } }).frappe?.boot;
  const cfg = boot?.ury_pos_loyalty;
  if (!cfg) return null;
  if ((cfg as { lookup_only?: unknown }).lookup_only) return null;
  const root = (cfg as { method_root?: unknown }).method_root;
  return { root: typeof root === 'string' && /^[\w.]+$/.test(root) ? root : DEFAULT_LOYALTY_ROOT };
}

const KNOWN: LoyaltyErrorCode[] = [
  'NOT_A_MEMBER', 'WRONG_CODE', 'ATTEMPTS_EXCEEDED', 'CODE_EXPIRED', 'RATE_LIMITED', 'INSUFFICIENT_POINTS', 'TOKEN_EXPIRED',
  'INVALID_PHONE', 'INVALID_POINTS', 'ORDER_CLOSED', 'ORDER_NOT_FOUND', 'SEND_FAILED', 'LOYALTY_UNAVAILABLE',
  'CONSENT_REQUIRED', 'OPTED_OUT', 'WRONG_BRANCH',
];

/** Map a refusal (server body or thrown error) to a code; matches explicit codes first, then common wording. */
export function loyaltyErrorCode(err: unknown): LoyaltyErrorCode {
  const e = err as { code?: string; error?: { code?: string; message?: string } | string; message?: string; exc_type?: string; _server_messages?: string };
  const explicit = (typeof e?.error === 'object' ? e.error?.code : undefined) || e?.code || e?.exc_type;
  const up = String(explicit || '').toUpperCase();
  const hit = KNOWN.find((k) => up === k);
  if (hit) return hit;
  const text = [typeof e?.error === 'string' ? e.error : (e?.error as { message?: string })?.message, e?.message, e?._server_messages]
    .filter(Boolean).join(' ').toLowerCase();
  if (/attempt|locked|too many tries/.test(text)) return 'ATTEMPTS_EXCEEDED';
  if (/expired/.test(text)) return text.includes('token') ? 'TOKEN_EXPIRED' : 'CODE_EXPIRED';
  if (/(wrong|invalid|incorrect).*(code|otp)/.test(text)) return 'WRONG_CODE';
  if (/rate|too many/.test(text)) return 'RATE_LIMITED';
  if (/not (a )?member|no member/.test(text)) return 'NOT_A_MEMBER';
  if (/insufficient|not enough points/.test(text)) return 'INSUFFICIENT_POINTS';
  return 'UNKNOWN';
}

function reasonOf(err: unknown): string | null {
  const e = err as { error?: { reason?: unknown } | string };
  const reason = typeof e?.error === 'object' ? e.error?.reason : undefined;
  return typeof reason === 'string' && reason ? reason.toUpperCase() : null;
}

function messageOf(err: unknown): string {
  const e = err as { error?: { message?: string } | string; message?: string };
  if (typeof e?.error === 'string') return e.error;
  return e?.error?.message || e?.message || '';
}

async function post<T>(method: string, args: Record<string, unknown>): Promise<T> {
  const cfg = loyaltyConfig();
  const root = cfg?.root || DEFAULT_LOYALTY_ROOT;
  let body: (T & { ok?: boolean; error?: unknown }) | undefined;
  try {
    const res = (await call.post(`${root}.${method}`, args)) as { message?: T & { ok?: boolean; error?: unknown } };
    body = res?.message;
  } catch (err) {
    throw new LoyaltyError(loyaltyErrorCode(err), messageOf(err));
  }
  if (!body || body.error || body.ok === false) {
    throw new LoyaltyError(loyaltyErrorCode(body ?? {}), messageOf(body ?? {}), reasonOf(body ?? {}));
  }
  return body as T;
}

export const posLoyaltyApi = {
  lookup: (phone: string) => post<LoyaltyMember>('lookup', { phone }),
  enrol: (phone: string, name: string) => post<LoyaltyEnrolled>('enrol', { phone, name, consent: 1 }),
  status: (order: string) => post<LoyaltyStatus>('status', { order }),
  sendCode: (phone: string) => post<LoyaltyCodeSent>('send_code', { phone }),
  verifyCode: (phone: string, code: string) => post<LoyaltyWallet>('verify_code', { phone, code }),
  applyPoints: (redeem_token: string, points: number, order: string) =>
    post<LoyaltyApplied>('apply_points', { redeem_token, points, order }),
  removePoints: (order: string) => post<{ ok: boolean }>('remove_points', { order }),
};

export type PosLoyaltyApi = typeof posLoyaltyApi;

/** Largest redeemable whole points: balance, the engine's limit for this bill and the bill itself.
 * max_points is the engine's real limit: 0 means nothing is redeemable, not "no cap". */
export function maxRedeemable(
  wallet: Pick<LoyaltyWallet, 'balance' | 'max_points' | 'point_value'> & { step?: number | null },
  billTotal: number,
): number {
  const byBill = wallet.point_value > 0 ? Math.floor(billTotal / wallet.point_value + 1e-9) : 0;
  const most = Math.max(0, Math.floor(Math.min(wallet.balance, wallet.max_points || 0, byBill)));
  const step = Math.max(1, Math.floor(wallet.step || 1));
  return most - (most % step);
}

/** Display name for a tier: the server's tier_name, else the code after its last "-" made readable, the same rule as the
 * server and Serve ("URYSQ-SILVER" -> "Silver", "URYSQ-GOLD_PLUS" -> "Gold Plus"). */
export function tierLabel(member: { tier?: string | null; tier_name?: string | null } | null | undefined): string {
  if (!member) return '';
  if (member.tier_name && member.tier_name.trim()) return member.tier_name.trim();
  const code = (member.tier || '').trim();
  if (!code) return '';
  const last = code.split('-').pop() || '';
  return last.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}
