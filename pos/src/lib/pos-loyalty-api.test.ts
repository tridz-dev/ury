import { describe, expect, it, vi, beforeEach } from 'vitest';
const post = vi.hoisted(() => vi.fn());
vi.mock('@ury/core', () => ({ call: { post } }));
import { loyaltyConfig, loyaltyErrorCode, loyaltyMissing, maxRedeemable, posLoyaltyApi, LoyaltyError, tierLabel, LEGACY_CAPABILITIES } from './pos-loyalty-api';

describe('pos-loyalty-api', () => {
  beforeEach(() => { post.mockReset(); (window as unknown as { frappe?: unknown }).frappe = undefined; });

  it('is off without the boot flag and uses the layer root when on', async () => {
    expect(loyaltyConfig()).toBeNull();
    (window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: true } };
    post.mockResolvedValue({ message: { found: true } });
    await posLoyaltyApi.lookup('123');
    expect(post).toHaveBeenCalledWith('ury.loyalty.api.lookup', { phone: '123' });
  });

  it('reads capabilities from the boot over safe defaults', () => {
    (window as unknown as { frappe?: unknown }).frappe = {
      boot: { ury_pos_loyalty: { method_root: 'ury.loyalty.api', capabilities: { redeem_requires_code: false, code_channels: ['APP'], step: 0, tiers: true } } },
    };
    const cfg = loyaltyConfig()!;
    expect(cfg.legacy).toBe(false);
    expect(cfg.capabilities.redeem_requires_code).toBe(false);
    expect(cfg.capabilities.code_channels).toEqual(['app']);
    expect(cfg.capabilities.step).toBe(1);
    expect(cfg.capabilities.tiers).toBe(true);
    expect(cfg.capabilities.redeem_mode).toBe('tender');
    expect(cfg.capabilities.holds).toBe(false);
  });

  it('calls the layer methods: quote, apply, remove', async () => {
    (window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: { method_root: 'ury.loyalty.api', capabilities: {} } } };
    post.mockResolvedValueOnce({ message: { ok: true, balance: 10, point_value: 1, min_points: 0, max_points: 10 } });
    await posLoyaltyApi.quote('INV-1', '555', null, 'CUST-1');
    expect(post).toHaveBeenLastCalledWith('ury.loyalty.api.quote', { order: 'INV-1', phone: '555', customer: 'CUST-1' });
    post.mockResolvedValueOnce({ message: { ok: true, points: 5, amount: 5, redeem_mode: 'tender' } });
    expect(await posLoyaltyApi.apply('INV-1', 5, null, 'CUST-1')).toMatchObject({ amount: 5, redeem_mode: 'tender' });
    expect(post).toHaveBeenLastCalledWith('ury.loyalty.api.apply', { order: 'INV-1', points: 5, customer: 'CUST-1' });
    post.mockResolvedValueOnce({ message: { ok: true } });
    await posLoyaltyApi.remove('INV-1');
    expect(post).toHaveBeenLastCalledWith('ury.loyalty.api.remove', { order: 'INV-1' });
  });

  it('speaks the earlier method names to an older server without capabilities', async () => {
    (window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: { method_root: 'old.root' } } };
    const cfg = loyaltyConfig()!;
    expect(cfg.legacy).toBe(true);
    expect(cfg.capabilities).toEqual(LEGACY_CAPABILITIES);
    post.mockResolvedValueOnce({ message: { ok: true, redeem_token: 't', balance: 1, point_value: 1, min_points: 0, max_points: 1 } });
    await posLoyaltyApi.quote('INV-1', '555', '123456');
    expect(post).toHaveBeenLastCalledWith('old.root.verify_code', { phone: '555', code: '123456' });
    post.mockResolvedValueOnce({ message: { ok: true, discount_amount: 7, hold_id: 'H' } });
    expect(await posLoyaltyApi.apply('INV-1', 14, 't')).toEqual({ ok: true, points: 14, amount: 7, redeem_mode: 'discount', hold_id: 'H' });
    expect(post).toHaveBeenLastCalledWith('old.root.apply_points', { redeem_token: 't', points: 14, order: 'INV-1' });
    post.mockResolvedValueOnce({ message: { applied: true, discount_amount: 7 } });
    expect(await posLoyaltyApi.status('INV-1')).toMatchObject({ amount: 7, redeem_mode: 'discount' });
    post.mockResolvedValueOnce({ message: { ok: true } });
    await posLoyaltyApi.remove('INV-1');
    expect(post).toHaveBeenLastCalledWith('old.root.remove_points', { order: 'INV-1' });
  });

  it('knows the contract error codes', () => {
    for (const code of ['NOT_FOUND', 'BELOW_MINIMUM', 'REDEEM_CAP_EXCEEDED', 'CODE_REQUIRED', 'CODE_INVALID', 'PROVIDER_DOWN', 'OPTED_OUT']) {
      expect(loyaltyErrorCode({ error: { code } })).toBe(code);
    }
  });

  it('is off for a lookup-only (captain) boot', () => {
    (window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: { method_root: 'a.b', lookup_only: true } } };
    expect(loyaltyConfig()).toBeNull();
    (window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: { method_root: 'a.b', lookup_only: false } } };
    expect(loyaltyConfig()).toMatchObject({ root: 'a.b', legacy: true });
  });

  it('knows the enrol and branch refusals', async () => {
    post.mockResolvedValueOnce({ message: { ok: false, error: { code: 'OPTED_OUT', message: 'x' } } });
    await expect(posLoyaltyApi.enrol('1', 'A')).rejects.toMatchObject({ code: 'OPTED_OUT' });
    expect(loyaltyErrorCode({ error: { code: 'CONSENT_REQUIRED' } })).toBe('CONSENT_REQUIRED');
    expect(loyaltyErrorCode({ error: { code: 'WRONG_BRANCH' } })).toBe('WRONG_BRANCH');
  });

  it('turns ok:false bodies and thrown errors into coded errors', async () => {
    post.mockResolvedValueOnce({ message: { ok: false, error: { code: 'WRONG_CODE', message: 'x' } } });
    await expect(posLoyaltyApi.quote('INV-1', '1', '2')).rejects.toMatchObject({ code: 'WRONG_CODE' });
    post.mockRejectedValueOnce({ message: 'Too many attempts, locked' });
    await expect(posLoyaltyApi.quote('INV-1', '1', '2')).rejects.toBeInstanceOf(LoyaltyError);
    expect(loyaltyErrorCode({ message: 'Invalid OTP code' })).toBe('WRONG_CODE');
    expect(loyaltyErrorCode({ exc_type: 'ATTEMPTS_EXCEEDED' })).toBe('ATTEMPTS_EXCEEDED');
  });

  it('caps redeemable points by balance, max and bill', () => {
    expect(maxRedeemable({ balance: 800, max_points: 600, point_value: 0.5 }, 200)).toBe(400);
    expect(maxRedeemable({ balance: 100, max_points: 0, point_value: 1 }, 500)).toBe(0);
    expect(maxRedeemable({ balance: 100, max_points: 300, point_value: 1 }, 500)).toBe(100);
    expect(maxRedeemable({ balance: 437, max_points: 600, point_value: 1, step: 50 }, 500)).toBe(400);
  });
});

describe('tierLabel', () => {
  it("uses the server's tier_name only", () => {
    expect(tierLabel({ tier_name: ' Platinum Club ' })).toBe('Platinum Club');
    expect(tierLabel({ tier: 'URYSQ-PLATINUM' } as { tier_name?: string })).toBe('');
    expect(tierLabel({})).toBe('');
    expect(tierLabel(null)).toBe('');
  });
});

describe('loyaltyMissing', () => {
  it('is the server message a manager is sent, else nothing', () => {
    vi.stubGlobal('frappe', { boot: { ury_pos_loyalty_missing: 'No active Loyalty Program' } });
    expect(loyaltyMissing()).toBe('No active Loyalty Program');
    expect(loyaltyConfig()).toBeNull();
    vi.stubGlobal('frappe', { boot: {} });
    expect(loyaltyMissing()).toBeNull();
    vi.unstubAllGlobals();
  });
});
