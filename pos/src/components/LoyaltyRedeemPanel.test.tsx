import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import LoyaltyRedeemPanel from './LoyaltyRedeemPanel';
import { LoyaltyError, type PosLoyaltyApi } from '../lib/pos-loyalty-api';

vi.mock('@ury/core', () => ({
  formatCurrency: (n: number, cur?: string) => `${cur || 'Rs.'} ${Number(n).toFixed(2)}`,
  call: { post: vi.fn() },
}));
vi.mock('@ury/ui', async () => {
  const React = await import('react');
  return {
    Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    Input: React.forwardRef(({ variant: _v, size: _s, ...props }: any, ref: any) => <input ref={ref} {...props} />),
    Checkbox: React.forwardRef(({ size: _s, ...props }: any, ref: any) => <input type="checkbox" ref={ref} {...props} />),
  };
});
vi.mock('../i18n', () => ({ t: (key: string, p?: Record<string, unknown>) => (p ? `${key}:${JSON.stringify(p)}` : key) }));

const makeApi = (over: Partial<PosLoyaltyApi> = {}): PosLoyaltyApi => ({
  lookup: vi.fn(async () => ({ found: true, customer: 'CUST-1', member_id: 'M-1', name: 'Asha', tier: 'Gold', has_points: true })),
  sendCode: vi.fn(async () => ({ sent: true, channel: 'whatsapp', expires_in: 300 })),
  verifyCode: vi.fn(async () => ({ ok: true, redeem_token: 'tok', balance: 800, point_value: 0.5, currency: 'INR', min_points: 100, max_points: 600 })),
  applyPoints: vi.fn(async () => ({ ok: true, discount_amount: 150, hold_id: 'H-1' })),
  removePoints: vi.fn(async () => ({ ok: true })),
  enrol: vi.fn(async () => ({ ok: true, member_id: 'M-NEW', customer: 'CUST-NEW' })),
  status: vi.fn(async () => ({ applied: false })),
  ...over,
}) as PosLoyaltyApi;

const setup = (api = makeApi()) => {
  const props = { onCustomer: vi.fn(), onDiscount: vi.fn(), onPayload: vi.fn(), onActiveChange: vi.fn(), onCancel: vi.fn() };
  render(<LoyaltyRedeemPanel invoice="INV-1" billTotal={500} api={api} {...props} />);
  return { api, ...props };
};

const toMember = async () => {
  fireEvent.click(screen.getByTestId('loyalty-open'));
  fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '9876543210' } });
  fireEvent.click(screen.getByText('loyalty.find'));
  await screen.findByTestId('loyalty-member');
};

const toCode = async () => {
  await toMember();
  fireEvent.click(screen.getByTestId('loyalty-send-code'));
  await screen.findByTestId('loyalty-code-0');
};

describe('LoyaltyRedeemPanel', () => {
  it('looks up the member and sets the bill customer', async () => {
    const { onCustomer } = setup();
    await toMember();
    expect(onCustomer).toHaveBeenCalledWith('CUST-1');
    fireEvent.click(screen.getByTestId('loyalty-send-code'));
    expect(await screen.findByText(/"channel":"WhatsApp"/)).toBeTruthy();
    expect(screen.getByTestId('loyalty-tier').textContent).toBe('Gold');
  });

  it('shows not-a-member', async () => {
    setup(makeApi({ lookup: vi.fn(async () => ({ found: false })) }));
    fireEvent.click(screen.getByTestId('loyalty-open'));
    fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByText('loyalty.find'));
    expect((await screen.findByTestId('loyalty-not-found')).textContent).toContain('loyalty.not_member_enrol');
    expect(screen.getByTestId('loyalty-enrol-open')).toBeTruthy();
  });

  it('pasting the code verifies, caps points by bill, applies and removes', async () => {
    const { api, onDiscount, onPayload } = setup();
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '12 34 56' } });
    await screen.findByTestId('loyalty-balance');
    expect(api.verifyCode).toHaveBeenCalledWith('9876543210', '123456');
    // starts empty: no prefill to the maximum
    expect((screen.getByTestId('loyalty-points') as HTMLInputElement).value).toBe('');
    expect((screen.getByTestId('loyalty-apply') as HTMLButtonElement).disabled).toBe(true);
    // bill 500 / 0.5 = 1000, max_points 600, balance 800 -> 600; min 100, 25% 150, 50% 300
    fireEvent.click(screen.getByTestId('loyalty-quick-max'));
    expect((screen.getByTestId('loyalty-points') as HTMLInputElement).value).toBe('600');
    fireEvent.click(screen.getByTestId('loyalty-quick-min'));
    expect((screen.getByTestId('loyalty-points') as HTMLInputElement).value).toBe('100');
    fireEvent.click(screen.getByTestId('loyalty-quick-25'));
    expect((screen.getByTestId('loyalty-points') as HTMLInputElement).value).toBe('150');
    fireEvent.change(screen.getByTestId('loyalty-points'), { target: { value: '300' } });
    fireEvent.click(screen.getByTestId('loyalty-apply'));
    await screen.findByTestId('loyalty-applied');
    expect(api.applyPoints).toHaveBeenCalledWith('tok', 300, 'INV-1');
    expect(onDiscount).toHaveBeenCalledWith(150);
    expect(onPayload).toHaveBeenCalledWith({ hold_id: 'H-1', points: 300, member_id: 'M-1' });
    fireEvent.click(screen.getByTestId('loyalty-remove'));
    await waitFor(() => expect(onDiscount).toHaveBeenLastCalledWith(0));
    expect(api.removePoints).toHaveBeenCalledWith('INV-1');
    expect(onPayload).toHaveBeenLastCalledWith(null);
    // single-use token: back on the member step, a new code is needed to use points again
    expect(await screen.findByTestId('loyalty-new-code')).toBeTruthy();
    expect(screen.queryByTestId('loyalty-points')).toBeNull();
    fireEvent.click(screen.getByTestId('loyalty-send-code'));
    await screen.findByTestId('loyalty-code-0');
    expect(api.sendCode).toHaveBeenCalledTimes(2);
  });

  it('max_points 0 means nothing is redeemable', async () => {
    setup(makeApi({ verifyCode: vi.fn(async () => ({ ok: true, redeem_token: 'tok', balance: 800, point_value: 0.5, min_points: 100, max_points: 0 })) }));
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '123456' } });
    expect((await screen.findByTestId('loyalty-not-enough')).textContent).toBe('loyalty.not_enough');
    expect((screen.getByTestId('loyalty-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('BELOW_MINIMUM shows the minimum; extra codes have their own messages', async () => {
    setup(makeApi({ applyPoints: vi.fn(async () => { throw new LoyaltyError('INSUFFICIENT_POINTS', 'min', 'BELOW_MINIMUM'); }) }));
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '123456' } });
    await screen.findByTestId('loyalty-balance');
    fireEvent.click(screen.getByTestId('loyalty-quick-50'));
    fireEvent.click(screen.getByTestId('loyalty-apply'));
    expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_below_minimum:{"n":100}');
  });

  it('maps SEND_FAILED to its message', async () => {
    setup(makeApi({ sendCode: vi.fn(async () => { throw new LoyaltyError('SEND_FAILED', 'x'); }) }));
    await toMember();
    fireEvent.click(screen.getByTestId('loyalty-send-code'));
    expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_send_failed');
  });

  it('typing digits auto-advances and a wrong code clears the boxes', async () => {
    setup(makeApi({ verifyCode: vi.fn(async () => { throw new LoyaltyError('WRONG_CODE', 'bad'); }) }));
    await toCode();
    '654321'.split('').forEach((d, i) => fireEvent.change(screen.getByTestId(`loyalty-code-${i}`), { target: { value: d } }));
    expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_wrong_code');
    expect((screen.getByTestId('loyalty-code-0') as HTMLInputElement).value).toBe('');
  });

  it('blocks resend after attempts are exceeded', async () => {
    setup(makeApi({ verifyCode: vi.fn(async () => { throw new LoyaltyError('ATTEMPTS_EXCEEDED', 'locked'); }) }));
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '111111' } });
    expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_attempts');
    expect((screen.getByText('loyalty.resend') as HTMLButtonElement).disabled).toBe(true);
  });

  it('rejects points below the minimum', async () => {
    setup();
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '123456' } });
    await screen.findByTestId('loyalty-balance');
    fireEvent.change(screen.getByTestId('loyalty-points'), { target: { value: '50' } });
    expect((screen.getByTestId('loyalty-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('reports mid-flow to the dialog and Cancel loyalty resets', async () => {
    const { onActiveChange, onCancel } = setup();
    await toMember();
    expect(onActiveChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByTestId('loyalty-cancel'));
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    expect(onCancel).toHaveBeenCalled();
    expect(screen.getByTestId('loyalty-open').textContent).toBe('loyalty.button');
  });

  it('continue without points keeps the member and ends mid-flow', async () => {
    const { onActiveChange, onCancel } = setup();
    await toMember();
    fireEvent.click(screen.getByTestId('loyalty-done'));
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByTestId('loyalty-open').textContent).toContain('loyalty.button_member');
  });

  it('shows tier_name, else a readable tier code', async () => {
    setup(makeApi({ lookup: vi.fn(async () => ({ found: true, customer: 'C', member_id: 'M', name: 'A', tier: 'URYSQ-PLATINUM', has_points: true })) }));
    await toMember();
    expect(screen.getByTestId('loyalty-tier').textContent).toBe('Platinum');
  });

  it('code entry works without sending a code (app / WhatsApp codes)', async () => {
    const { api } = setup();
    await toMember();
    expect(screen.getByTestId('loyalty-ask-code').textContent).toBe('loyalty.ask_code');
    fireEvent.click(screen.getByTestId('loyalty-enter-code'));
    await screen.findByTestId('loyalty-code-0');
    expect(api.sendCode).not.toHaveBeenCalled();
    expect(screen.getByTestId('loyalty-ask-code')).toBeTruthy();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '424242' } });
    await screen.findByTestId('loyalty-balance');
    expect(api.verifyCode).toHaveBeenCalledWith('9876543210', '424242');
  });

  it('restores applied points from status() on reopen', async () => {
    const api = makeApi({
      status: vi.fn(async () => ({ applied: true, points: 200, discount_amount: 100, member_id: 'M-1', name: 'Asha', tier: 'URYSQ-GOLD', tier_name: 'Gold', customer: 'CUST-1', hold_id: 'H-7' })),
    });
    const { onDiscount, onPayload } = setup(api);
    expect((await screen.findByTestId('loyalty-applied')).textContent).toContain('loyalty.applied:{"n":200}');
    expect(api.status).toHaveBeenCalledWith('INV-1');
    expect(onPayload).toHaveBeenCalledWith({ hold_id: 'H-7', points: 200, member_id: 'M-1' });
    expect(onDiscount).toHaveBeenCalledWith(100);
    expect(screen.getByTestId('loyalty-remove')).toBeTruthy();
    expect(api.sendCode).not.toHaveBeenCalled();
  });

  it('starts with the phone of the member attached in Serve', async () => {
    const api = makeApi({ status: vi.fn(async () => ({ applied: false, phone: '+971550000010' })) });
    setup(api);
    await waitFor(() => expect(api.status).toHaveBeenCalledWith('INV-1'));
    fireEvent.click(screen.getByTestId('loyalty-open'));
    await waitFor(() => expect((screen.getByLabelText('loyalty.phone_label') as HTMLInputElement).value).toBe('+971550000010'));
  });

  it('enrols a walk-in with consent, then continues earn-only', async () => {
    const { api, onCustomer } = setup(makeApi({ lookup: vi.fn(async () => ({ found: false })) }));
    fireEvent.click(screen.getByTestId('loyalty-open'));
    fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByText('loyalty.find'));
    fireEvent.click(await screen.findByTestId('loyalty-enrol-open'));
    fireEvent.change(screen.getByTestId('loyalty-enrol-name'), { target: { value: 'Ravi' } });
    expect((screen.getByTestId('loyalty-enrol-submit') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('loyalty-enrol-consent'));
    fireEvent.click(screen.getByTestId('loyalty-enrol-submit'));
    await screen.findByTestId('loyalty-member');
    expect(api.enrol).toHaveBeenCalledWith('9876543210', 'Ravi');
    expect(onCustomer).toHaveBeenCalledWith('CUST-NEW');
    expect(screen.getByTestId('loyalty-earn-only')).toBeTruthy();
    expect(screen.queryByTestId('loyalty-send-code')).toBeNull();
  });

  it('says why an opted-out guest cannot be enrolled', async () => {
    const enrol = vi.fn(async () => { throw new LoyaltyError('OPTED_OUT', 'x'); });
    setup(makeApi({ lookup: vi.fn(async () => ({ found: false })), enrol }));
    fireEvent.click(screen.getByTestId('loyalty-open'));
    fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByText('loyalty.find'));
    fireEvent.click(await screen.findByTestId('loyalty-enrol-open'));
    fireEvent.change(screen.getByTestId('loyalty-enrol-name'), { target: { value: 'Ravi' } });
    fireEvent.click(screen.getByTestId('loyalty-enrol-consent'));
    fireEvent.click(screen.getByTestId('loyalty-enrol-submit'));
    expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_opted_out');
    // no point retrying: the guest re-joins from the app
    expect((screen.getByTestId('loyalty-enrol-submit') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows amounts in the bill currency and keeps points to the step', async () => {
    const api = makeApi({
      verifyCode: vi.fn(async () => ({ ok: true, redeem_token: 'tok', balance: 800, point_value: 0.5, currency: 'INR', min_points: 100, max_points: 600, step: 50 })),
    });
    const props = { onCustomer: vi.fn(), onDiscount: vi.fn(), onPayload: vi.fn() };
    render(<LoyaltyRedeemPanel invoice="INV-1" currency="AED" billTotal={500} api={api} {...props} />);
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '123456' } });
    await screen.findByTestId('loyalty-points');
    expect(screen.getByText('AED 400.00')).toBeTruthy();
    expect(screen.getByTestId('loyalty-step')).toBeTruthy();
    fireEvent.change(screen.getByTestId('loyalty-points'), { target: { value: '125' } });
    expect((screen.getByTestId('loyalty-apply') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('loyalty-points'), { target: { value: '150' } });
    expect((screen.getByTestId('loyalty-apply') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('loyalty-apply').textContent).toContain('AED 75.00');
  });
});
