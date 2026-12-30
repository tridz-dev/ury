import { describe, expect, it, vi, beforeEach } from 'vitest';
const post = vi.hoisted(() => vi.fn());
vi.mock('@ury/core', () => ({ call: { post } }));
import { loyaltyConfig, loyaltyErrorCode, maxRedeemable, posLoyaltyApi, LoyaltyError, tierLabel } from './pos-loyalty-api';

describe('pos-loyalty-api', () => {
  beforeEach(() => { post.mockReset(); (window as unknown as { frappe?: unknown }).frappe = undefined; });

  it('is off without the boot flag and uses the default root when on', async () => {
    expect(loyaltyConfig()).toBeNull();
    (window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: true } };
    post.mockResolvedValue({ message: { found: true } });
    await posLoyaltyApi.lookup('123');
    expect(post).toHaveBeenCalledWith('urysquare.api.v1.pos_loyalty.lookup', { phone: '123' });
  });

  it('is off for a lookup-only (captain) boot', () => {
    (window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: { method_root: 'a.b', lookup_only: true } } };
    expect(loyaltyConfig()).toBeNull();
    (window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: { method_root: 'a.b', lookup_only: false } } };
    expect(loyaltyConfig()).toEqual({ root: 'a.b' });
  });

  it('knows the enrol and branch refusals', async () => {
    post.mockResolvedValueOnce({ message: { ok: false, error: { code: 'OPTED_OUT', message: 'x' } } });
    await expect(posLoyaltyApi.enrol('1', 'A')).rejects.toMatchObject({ code: 'OPTED_OUT' });
    expect(loyaltyErrorCode({ error: { code: 'CONSENT_REQUIRED' } })).toBe('CONSENT_REQUIRED');
    expect(loyaltyErrorCode({ error: { code: 'WRONG_BRANCH' } })).toBe('WRONG_BRANCH');
  });

  it('turns ok:false bodies and thrown errors into coded errors', async () => {
    post.mockResolvedValueOnce({ message: { ok: false, error: { code: 'WRONG_CODE', message: 'x' } } });
    await expect(posLoyaltyApi.verifyCode('1', '2')).rejects.toMatchObject({ code: 'WRONG_CODE' });
    post.mockRejectedValueOnce({ message: 'Too many attempts, locked' });
    await expect(posLoyaltyApi.verifyCode('1', '2')).rejects.toBeInstanceOf(LoyaltyError);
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
  it('prefers tier_name and prettifies codes', () => {
    expect(tierLabel({ tier: 'URYSQ-PLATINUM', tier_name: 'Platinum Club' })).toBe('Platinum Club');
    expect(tierLabel({ tier: 'URYSQ-PLATINUM' })).toBe('Platinum');
    expect(tierLabel({ tier: 'GOLD' })).toBe('Gold');
    expect(tierLabel({ tier: 'URYSQ-GOLD_PLUS' })).toBe('Gold Plus');
    expect(tierLabel({ tier: 'URYSQ-SILVER' })).toBe('Silver');
    expect(tierLabel({ tier: 'gold_plus' })).toBe('Gold Plus');
    expect(tierLabel({})).toBe('');
  });
});
