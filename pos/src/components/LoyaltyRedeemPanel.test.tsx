import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import LoyaltyRedeemPanel from './LoyaltyRedeemPanel';
import { LoyaltyError, type PosLoyaltyApi } from '../lib/pos-loyalty-api';

vi.mock('@ury/core', () => ({ formatCurrency: (n: number) => `Rs. ${Number(n).toFixed(2)}`, call: { post: vi.fn() } }));
vi.mock('@ury/ui', async () => {
  const React = await import('react');
  return {
    Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    Input: React.forwardRef((props: any, ref: any) => <input ref={ref} {...props} />),
  };
});
vi.mock('../i18n', () => ({ t: (key: string, p?: Record<string, unknown>) => (p ? `${key}:${JSON.stringify(p)}` : key) }));

const makeApi = (over: Partial<PosLoyaltyApi> = {}): PosLoyaltyApi => ({
  lookup: vi.fn(async () => ({ found: true, customer: 'CUST-1', member_id: 'M-1', name: 'Asha', tier: 'Gold', has_points: true })),
  sendCode: vi.fn(async () => ({ sent: true, channel: 'whatsapp', expires_in: 300 })),
  verifyCode: vi.fn(async () => ({ ok: true, redeem_token: 'tok', balance: 800, point_value: 0.5, currency: 'INR', min_points: 100, max_points: 600 })),
  applyPoints: vi.fn(async () => ({ ok: true, discount_amount: 150, hold_id: 'H-1' })),
  removePoints: vi.fn(async () => ({ ok: true })),
  ...over,
});

const setup = (api = makeApi()) => {
  const props = { onCustomer: vi.fn(), onDiscount: vi.fn(), onPayload: vi.fn() };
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
    expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_not_member');
  });

  it('pasting the code verifies, caps points by bill, applies and removes', async () => {
    const { api, onDiscount, onPayload } = setup();
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '12 34 56' } });
    await screen.findByTestId('loyalty-balance');
    expect(api.verifyCode).toHaveBeenCalledWith('9876543210', '123456');
    // bill 500 / 0.5 = 1000, max_points 600, balance 800 -> 600
    expect((screen.getByTestId('loyalty-points') as HTMLInputElement).value).toBe('600');
    fireEvent.change(screen.getByTestId('loyalty-points'), { target: { value: '300' } });
    fireEvent.click(screen.getByTestId('loyalty-apply'));
    await screen.findByTestId('loyalty-applied');
    expect(api.applyPoints).toHaveBeenCalledWith('tok', 300, 'INV-1');
    expect(onDiscount).toHaveBeenCalledWith(150);
    expect(onPayload).toHaveBeenCalledWith({ hold_id: 'H-1', points: 300, member_id: 'M-1' });
    fireEvent.click(screen.getByTestId('loyalty-remove'));
    await waitFor(() => expect(onDiscount).toHaveBeenLastCalledWith(0));
    expect(api.removePoints).toHaveBeenCalledWith('INV-1');
    expect(onPayload).toHaveBeenLastCalledWith(undefined);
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
});
