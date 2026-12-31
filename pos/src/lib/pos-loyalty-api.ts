/**
 * Cashier loyalty, provider-neutral. Optional: the POS shows the Loyalty action only when the server sets
 * `frappe.boot.ury_pos_loyalty` = `{ method_root, provider, lookup_only, capabilities }` (URY Loyalty Settings).
 *
 * Contract (whitelisted POST methods under the method root, default `ury.loyalty.api`):
 *   lookup(phone)                               -> {found, customer, member_id, name, tier_name, has_points}
 *   enrol(phone, name, consent=1)               -> {ok, member_id, customer, pending, already_member, tier_name}
 *   status(order)                               -> {applied, points, amount, redeem_mode, member_id, name, tier_name,
 *                                                   customer, hold_id, expires_at, phone}
 *   send_code(phone)                            -> {sent, channel, expires_in}     only with code_channels "pos"
 *   quote(order, phone, customer?, code?)       -> {ok, balance, point_value, min_points, max_points, step, currency,
 *                                                   redeem_token, customer, member_id, name, tier_name}
 *   apply(order, points, redeem_token?, customer?) -> {ok, points, amount, redeem_mode, hold_id}
 *   remove(order)                               -> {ok}
 * The capabilities object decides which steps the panel shows (code step, holds, tiers, enrol, consent).
 * redeem_mode "tender": the points are a payment line on the bill (ERPNext loyalty_amount); "discount": a discount.
 * make_invoice reads extension_payload.pos_loyalty: no key keeps what is on the bill, null drops it.
 * A refusal is either a thrown Frappe error or `{ok: false, error: {code, message, reason?}}`; see `loyaltyErrorCode`.
 *
 * An older server that boots with its own method root and no capabilities is spoken to with the earlier method names
 * (verify_code, apply_points, remove_points) and treated as a code-based discount provider.
 */
import { call } from '@ury/core';

export const DEFAULT_LOYALTY_ROOT = 'ury.loyalty.api';

export interface LoyaltyCapabilities {
  provider_label: string;
  currency_value_per_point: number;
  redeem_mode: 'tender' | 'discount';
  redeem_requires_code: boolean;
  /** Where a member gets a redeem code: "pos" (the cashier sends it), "app", "whatsapp". */
  code_channels: string[];
  holds: boolean;
  min_points: number;
  max_points: number;
  step: number;
  per_bill_cap: number;
  tiers: boolean;
  enrol: boolean;
  consent_required: boolean;
  history: boolean;
  rewards: boolean;
  vouchers: boolean;
  stamps: boolean;
  games: boolean;
  gift: boolean;
  referral: boolean;
}

const BASE_CAPABILITIES: LoyaltyCapabilities = {
  provider_label: '',
  currency_value_per_point: 0,
  redeem_mode: 'tender',
  redeem_requires_code: false,
  code_channels: [],
  holds: false,
  min_points: 0,
  max_points: 0,
  step: 1,
  per_bill_cap: 0,
  tiers: false,
  enrol: false,
  consent_required: false,
  history: false,
  rewards: false,
  vouchers: false,
  stamps: false,
  games: false,
  gift: false,
  referral: false,
};

/** What an older server without a capabilities object did: a code from the app, WhatsApp or the till; a discount. */
export const LEGACY_CAPABILITIES: LoyaltyCapabilities = {
  ...BASE_CAPABILITIES,
  redeem_mode: 'discount',
  redeem_requires_code: true,
  code_channels: ['app', 'whatsapp', 'pos'],
  holds: true,
  tiers: true,
  enrol: true,
  consent_required: true,
};

export interface LoyaltyConfig {
  root: string;
  capabilities: LoyaltyCapabilities;
  /** Older server: earlier method names. */
  legacy: boolean;
}

export interface LoyaltyMember {
  found: boolean;
  customer?: string | null;
  member_id?: string | null;
  name?: string | null;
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
  /** Money the points pay (tender) or take off (discount). */
  amount?: number | null;
  redeem_mode?: 'tender' | 'discount' | null;
  member_id?: string | null;
  name?: string | null;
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
  ok?: boolean;
  /** Only providers that need one for apply. */
  redeem_token?: string | null;
  balance: number;
  point_value: number;
  currency?: string | null;
  min_points: number;
  max_points: number;
  /** Points are used in multiples of this (1 when absent). */
  step?: number | null;
  customer?: string | null;
  tier_name?: string | null;
}

export interface LoyaltyApplied {
  ok: boolean;
  points: number;
  amount: number;
  redeem_mode: 'tender' | 'discount';
  hold_id?: string | null;
}

export type LoyaltyErrorCode =
  // the provider contract
  | 'NOT_FOUND'
  | 'OPTED_OUT'
  | 'INSUFFICIENT_POINTS'
  | 'BELOW_MINIMUM'
  | 'REDEEM_CAP_EXCEEDED'
  | 'CODE_REQUIRED'
  | 'CODE_INVALID'
  | 'PROVIDER_DOWN'
  | 'PHONE_SHARED'
  // requests
  | 'INVALID_PHONE'
  | 'INVALID_POINTS'
  | 'ORDER_CLOSED'
  | 'ORDER_NOT_FOUND'
  | 'WRONG_BRANCH'
  | 'CONSENT_REQUIRED'
  | 'RATE_LIMITED'
  | 'NOT_SUPPORTED'
  | 'DISABLED'
  // older servers
  | 'NOT_A_MEMBER'
  | 'WRONG_CODE'
  | 'ATTEMPTS_EXCEEDED'
  | 'CODE_EXPIRED'
  | 'TOKEN_EXPIRED'
  | 'SEND_FAILED'
  | 'LOYALTY_UNAVAILABLE'
  | 'UNKNOWN';

export class LoyaltyError extends Error {
  /** The provider's detail behind the code (CODE_EXPIRED under CODE_INVALID, BELOW_MINIMUM under INSUFFICIENT_POINTS). */
  constructor(public code: LoyaltyErrorCode, message: string, public reason: string | null = null) {
    super(message);
  }
}

function bootConfig(): Record<string, unknown> | null {
  const boot = (window as unknown as { frappe?: { boot?: { ury_pos_loyalty?: unknown } } }).frappe?.boot;
  const cfg = boot?.ury_pos_loyalty;
  if (!cfg) return null;
  return typeof cfg === 'object' ? (cfg as Record<string, unknown>) : {};
}

/** The server's capabilities over safe defaults; an older server without them gets the legacy set. */
export function readCapabilities(raw: unknown, legacy: boolean): LoyaltyCapabilities {
  const base = legacy ? LEGACY_CAPABILITIES : BASE_CAPABILITIES;
  if (!raw || typeof raw !== 'object') return { ...base };
  const caps = { ...base, ...(raw as Partial<LoyaltyCapabilities>) };
  caps.code_channels = Array.isArray(caps.code_channels) ? caps.code_channels.map((c) => String(c).toLowerCase()) : [];
  caps.redeem_mode = caps.redeem_mode === 'discount' ? 'discount' : 'tender';
  caps.step = Math.max(1, Math.floor(Number(caps.step) || 1));
  return caps;
}

/** What is still to be set up before loyalty can work; the server sends it to managers only. */
export function loyaltyMissing(): string | null {
  const boot = (window as unknown as { frappe?: { boot?: { ury_pos_loyalty_missing?: unknown } } }).frappe?.boot;
  return typeof boot?.ury_pos_loyalty_missing === 'string' ? boot.ury_pos_loyalty_missing : null;
}

export function loyaltyConfig(): LoyaltyConfig | null {
  const cfg = bootConfig();
  if (!cfg) return null;
  if (cfg.lookup_only) return null;
  const root = typeof cfg.method_root === 'string' && /^[\w.]+$/.test(cfg.method_root) ? cfg.method_root : DEFAULT_LOYALTY_ROOT;
  const legacy = root !== DEFAULT_LOYALTY_ROOT && !cfg.capabilities;
  return { root, legacy, capabilities: readCapabilities(cfg.capabilities, legacy) };
}

const KNOWN: LoyaltyErrorCode[] = [
  'NOT_FOUND', 'OPTED_OUT', 'INSUFFICIENT_POINTS', 'BELOW_MINIMUM', 'REDEEM_CAP_EXCEEDED', 'CODE_REQUIRED', 'CODE_INVALID',
  'PROVIDER_DOWN', 'INVALID_PHONE', 'INVALID_POINTS', 'ORDER_CLOSED', 'ORDER_NOT_FOUND', 'WRONG_BRANCH', 'CONSENT_REQUIRED',
  'RATE_LIMITED', 'NOT_SUPPORTED', 'DISABLED', 'NOT_A_MEMBER', 'WRONG_CODE', 'ATTEMPTS_EXCEEDED', 'CODE_EXPIRED',
  'TOKEN_EXPIRED', 'SEND_FAILED', 'LOYALTY_UNAVAILABLE', 'PHONE_SHARED',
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
  if (/insufficient|not enough points|enough loyalty points/.test(text)) return 'INSUFFICIENT_POINTS';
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
  const root = loyaltyConfig()?.root || DEFAULT_LOYALTY_ROOT;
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

const legacy = () => !!loyaltyConfig()?.legacy;
type LegacyAmount = { discount_amount?: number | null; amount?: number | null };
const amountOf = (r: LegacyAmount) => Number(r.amount ?? r.discount_amount ?? 0) || 0;

export const posLoyaltyApi = {
  lookup: (phone: string) => post<LoyaltyMember>('lookup', { phone }),
  enrol: (phone: string, name: string) => post<LoyaltyEnrolled>('enrol', { phone, name, consent: 1 }),
  status: async (order: string): Promise<LoyaltyStatus> => {
    const s = await post<LoyaltyStatus & LegacyAmount>('status', { order });
    return { ...s, amount: amountOf(s), redeem_mode: s.redeem_mode || (legacy() ? 'discount' : 'tender') };
  },
  sendCode: (phone: string) => post<LoyaltyCodeSent>('send_code', { phone }),
  /** The member's redeemable points on this bill; `code` only for providers that need one. */
  quote: (order: string, phone: string, code?: string | null, customer?: string | null) =>
    legacy()
      ? post<LoyaltyWallet>('verify_code', { phone, code: code || '' })
      : post<LoyaltyWallet>('quote', { order, phone, ...(code ? { code } : {}), ...(customer ? { customer } : {}) }),
  apply: async (order: string, points: number, redeemToken?: string | null, customer?: string | null): Promise<LoyaltyApplied> => {
    if (legacy()) {
      const r = await post<LegacyAmount & { hold_id?: string }>('apply_points', { redeem_token: redeemToken || '', points, order });
      return { ok: true, points, amount: amountOf(r), redeem_mode: 'discount', hold_id: r.hold_id ?? null };
    }
    const r = await post<LoyaltyApplied>('apply', {
      order, points, ...(redeemToken ? { redeem_token: redeemToken } : {}), ...(customer ? { customer } : {}),
    });
    return { ...r, amount: Number(r.amount) || 0, redeem_mode: r.redeem_mode === 'discount' ? 'discount' : 'tender' };
  },
  remove: (order: string) => post<{ ok: boolean }>(legacy() ? 'remove_points' : 'remove', { order }),
};

export type PosLoyaltyApi = typeof posLoyaltyApi;

/** Largest redeemable whole points: balance, the provider's limit for this bill and the bill itself.
 * max_points is the provider's real limit: 0 means nothing is redeemable, not "no cap". */
export function maxRedeemable(
  wallet: Pick<LoyaltyWallet, 'balance' | 'max_points' | 'point_value'> & { step?: number | null },
  billTotal: number,
): number {
  const byBill = wallet.point_value > 0 ? Math.floor(billTotal / wallet.point_value + 1e-9) : 0;
  const most = Math.max(0, Math.floor(Math.min(wallet.balance, wallet.max_points || 0, byBill)));
  const step = Math.max(1, Math.floor(wallet.step || 1));
  return most - (most % step);
}

/** Display name for a tier: the server's tier_name only (the provider sends the name; codes are never parsed here). */
export function tierLabel(member: { tier_name?: string | null } | null | undefined): string {
  return member?.tier_name?.trim() || '';
}
