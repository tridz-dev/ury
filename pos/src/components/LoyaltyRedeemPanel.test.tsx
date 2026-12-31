import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import LoyaltyRedeemPanel from './LoyaltyRedeemPanel';
import { LEGACY_CAPABILITIES, LoyaltyError, type PosLoyaltyApi } from '../lib/pos-loyalty-api';

vi.mock('@ury/core', () => ({
  formatCurrency: (n: number, cur?: string) => `${cur || 'Rs.'} ${Number(n).toFixed(2)}`,
  call: { post: vi.fn() },
}));
vi.mock('@ury/ui', async () => {
  const React = await import('react');
  return {
    selectedClass: 'selected',
    Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    Input: React.forwardRef(({ variant: _v, size: _s, ...props }: any, ref: any) => <input ref={ref} {...props} />),
    Checkbox: React.forwardRef(({ size: _s, ...props }: any, ref: any) => <input type="checkbox" ref={ref} {...props} />),
  };
});
vi.mock('../i18n', () => ({ t: (key: string, p?: Record<string, unknown>) => (p ? `${key}:${JSON.stringify(p)}` : key) }));

const makeApi = (over: Partial<PosLoyaltyApi> = {}): PosLoyaltyApi => ({
  lookup: vi.fn(async () => ({ found: true, customer: 'CUST-1', member_id: 'M-1', name: 'Asha', tier_name: 'Gold', has_points: true })),
  sendCode: vi.fn(async () => ({ sent: true, channel: 'whatsapp', expires_in: 300 })),
  quote: vi.fn(async () => ({ ok: true, redeem_token: 'tok', balance: 800, point_value: 0.5, currency: 'INR', min_points: 100, max_points: 600 })),
  apply: vi.fn(async () => ({ ok: true, points: 300, amount: 150, redeem_mode: 'discount' as const, hold_id: 'H-1' })),
  remove: vi.fn(async () => ({ ok: true })),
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
    expect(onCustomer.mock.calls[0][0]).toBe('CUST-1');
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
    expect(api.quote).toHaveBeenCalledWith('INV-1', '9876543210', '123456', 'CUST-1');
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
    expect(api.apply).toHaveBeenCalledWith('INV-1', 300, 'tok', 'CUST-1');
    expect(onDiscount).toHaveBeenCalledWith(150);
    expect(onPayload).toHaveBeenCalledWith({ hold_id: 'H-1', points: 300, member_id: 'M-1' });
    fireEvent.click(screen.getByTestId('loyalty-remove'));
    await waitFor(() => expect(onDiscount).toHaveBeenLastCalledWith(0));
    expect(api.remove).toHaveBeenCalledWith('INV-1');
    expect(onPayload).toHaveBeenLastCalledWith(null);
    // single-use token: back on the member step, a new code is needed to use points again
    expect(await screen.findByTestId('loyalty-new-code')).toBeTruthy();
    expect(screen.queryByTestId('loyalty-points')).toBeNull();
    fireEvent.click(screen.getByTestId('loyalty-send-code'));
    await screen.findByTestId('loyalty-code-0');
    expect(api.sendCode).toHaveBeenCalledTimes(2);
  });

  it('max_points 0 means nothing is redeemable', async () => {
    setup(makeApi({ quote: vi.fn(async () => ({ ok: true, redeem_token: 'tok', balance: 800, point_value: 0.5, min_points: 100, max_points: 0 })) }));
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '123456' } });
    expect((await screen.findByTestId('loyalty-not-enough')).textContent).toBe('loyalty.not_enough loyalty.continue_to_pay');
    expect(screen.queryByTestId('loyalty-apply')).toBeNull();
    expect(screen.getByTestId('loyalty-done')).toBeTruthy();
  });

  it('BELOW_MINIMUM shows the minimum; extra codes have their own messages', async () => {
    setup(makeApi({ apply: vi.fn(async () => { throw new LoyaltyError('INSUFFICIENT_POINTS', 'min', 'BELOW_MINIMUM'); }) }));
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
    setup(makeApi({ quote: vi.fn(async () => { throw new LoyaltyError('WRONG_CODE', 'bad'); }) }));
    await toCode();
    '654321'.split('').forEach((d, i) => fireEvent.change(screen.getByTestId(`loyalty-code-${i}`), { target: { value: d } }));
    expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_wrong_code');
    expect((screen.getByTestId('loyalty-code-0') as HTMLInputElement).value).toBe('');
  });

  it('blocks resend after attempts are exceeded', async () => {
    setup(makeApi({ quote: vi.fn(async () => { throw new LoyaltyError('ATTEMPTS_EXCEEDED', 'locked'); }) }));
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

  it('shows only the server tier_name, never a parsed tier code', async () => {
    setup(makeApi({ lookup: vi.fn(async () => ({ found: true, customer: 'C', member_id: 'M', name: 'A', tier: 'URYSQ-PLATINUM', has_points: true })) as any }));
    await toMember();
    expect(screen.queryByTestId('loyalty-tier')).toBeNull();
  });

  it('code entry works without sending a code (app / WhatsApp codes)', async () => {
    const { api } = setup();
    await toMember();
    expect(screen.getByTestId('loyalty-ask-code').textContent).toBe(
      'loyalty.ask_code_from:{"sources":"loyalty.source_app, loyalty.source_whatsapp, loyalty.source_or loyalty.source_pos"}',
    );
    fireEvent.click(screen.getByTestId('loyalty-enter-code'));
    await screen.findByTestId('loyalty-code-0');
    expect(api.sendCode).not.toHaveBeenCalled();
    expect(screen.getByTestId('loyalty-ask-code')).toBeTruthy();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '424242' } });
    await screen.findByTestId('loyalty-balance');
    expect(api.quote).toHaveBeenCalledWith('INV-1', '9876543210', '424242', 'CUST-1');
  });

  it('restores applied points from status() on reopen', async () => {
    const api = makeApi({
      status: vi.fn(async () => ({ applied: true, points: 200, amount: 100, redeem_mode: 'discount' as const, member_id: 'M-1', name: 'Asha', tier_name: 'Gold', customer: 'CUST-1', hold_id: 'H-7' })),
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
    expect(onCustomer).toHaveBeenCalledWith('CUST-NEW', 'Ravi');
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
      quote: vi.fn(async () => ({ ok: true, redeem_token: 'tok', balance: 800, point_value: 0.5, currency: 'INR', min_points: 100, max_points: 600, step: 50 })),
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

  describe('ERPNext-style provider (no code, no holds, tender)', () => {
    const ERP = {
      ...LEGACY_CAPABILITIES,
      provider_label: 'Rewards',
      redeem_mode: 'tender' as const,
      redeem_requires_code: false,
      code_channels: [],
      holds: false,
      tiers: false,
      enrol: true,
      consent_required: false,
    };
    const erpApi = (over: Partial<PosLoyaltyApi> = {}) =>
      makeApi({
        quote: vi.fn(async () => ({ ok: true, redeem_token: null, balance: 400, point_value: 0.5, min_points: 0, max_points: 400, step: 1 })),
        apply: vi.fn(async () => ({ ok: true, points: 200, amount: 100, redeem_mode: 'tender' as const, hold_id: null })),
        ...over,
      });
    const setupErp = (api = erpApi(), caps = ERP) => {
      const props = { onCustomer: vi.fn(), onDiscount: vi.fn(), onTender: vi.fn(), onPayload: vi.fn() };
      render(<LoyaltyRedeemPanel invoice="INV-1" billTotal={500} api={api} capabilities={caps} {...props} />);
      return { api, ...props };
    };

    it('skips the code step and pays points as a payment line', async () => {
      const { api, onTender, onDiscount, onPayload } = setupErp();
      await toMember();
      expect(screen.queryByTestId('loyalty-send-code')).toBeNull();
      expect(screen.queryByTestId('loyalty-enter-code')).toBeNull();
      expect(screen.queryByTestId('loyalty-tier')).toBeNull();
      fireEvent.click(screen.getByTestId('loyalty-use-points'));
      await screen.findByTestId('loyalty-balance');
      expect(api.quote).toHaveBeenCalledWith('INV-1', '9876543210', null, 'CUST-1');
      fireEvent.change(screen.getByTestId('loyalty-points'), { target: { value: '200' } });
      fireEvent.click(screen.getByTestId('loyalty-apply'));
      await screen.findByTestId('loyalty-applied');
      expect(api.apply).toHaveBeenCalledWith('INV-1', 200, null, 'CUST-1');
      expect(onTender).toHaveBeenCalledWith(100);
      expect(onDiscount).not.toHaveBeenCalled();
      expect(onPayload).toHaveBeenCalledWith({ points: 200, customer: 'CUST-1' });
      expect(screen.getByTestId('loyalty-applied-amount').textContent).toBe('Rs. 100.00');
      expect(screen.getByTestId('loyalty-tender-note')).toBeTruthy();
      fireEvent.click(screen.getByTestId('loyalty-remove'));
      await waitFor(() => expect(onTender).toHaveBeenLastCalledWith(0));
      expect(onPayload).toHaveBeenLastCalledWith(null);
      // no code to spend: points can be used again straight away
      expect(screen.queryByTestId('loyalty-new-code')).toBeNull();
      expect(screen.getByTestId('loyalty-use-points')).toBeTruthy();
    });

    it('enrols without a consent box when the provider does not ask for one', async () => {
      const { api } = setupErp(erpApi({ lookup: vi.fn(async () => ({ found: false })) }));
      fireEvent.click(screen.getByTestId('loyalty-open'));
      fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '9876543210' } });
      fireEvent.click(screen.getByText('loyalty.find'));
      fireEvent.click(await screen.findByTestId('loyalty-enrol-open'));
      expect(screen.queryByTestId('loyalty-enrol-consent')).toBeNull();
      fireEvent.change(screen.getByTestId('loyalty-enrol-name'), { target: { value: 'Ravi' } });
      fireEvent.click(screen.getByTestId('loyalty-enrol-submit'));
      await screen.findByTestId('loyalty-member');
      expect(api.enrol).toHaveBeenCalledWith('9876543210', 'Ravi');
    });

    it('hides enrolment when the provider has none', async () => {
      setupErp(erpApi({ lookup: vi.fn(async () => ({ found: false })) }), { ...ERP, enrol: false });
      fireEvent.click(screen.getByTestId('loyalty-open'));
      fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '9876543210' } });
      fireEvent.click(screen.getByText('loyalty.find'));
      expect((await screen.findByTestId('loyalty-not-found')).textContent).toContain('loyalty.error_not_member');
      expect(screen.queryByTestId('loyalty-enrol-open')).toBeNull();
    });

    it('restores tender points from status() and tells the dialog', async () => {
      const api = erpApi({
        status: vi.fn(async () => ({ applied: true, points: 80, amount: 40, redeem_mode: 'tender' as const, customer: 'CUST-1', name: 'Asha' })),
      });
      const { onTender, onPayload } = setupErp(api);
      await screen.findByTestId('loyalty-applied');
      expect(onTender).toHaveBeenCalledWith(40);
      expect(onPayload).toHaveBeenCalledWith({ points: 80, customer: 'CUST-1' });
    });

    it('shows the contract errors', async () => {
      setupErp(erpApi({ apply: vi.fn(async () => { throw new LoyaltyError('REDEEM_CAP_EXCEEDED', 'cap'); }) }));
      await toMember();
      fireEvent.click(screen.getByTestId('loyalty-use-points'));
      await screen.findByTestId('loyalty-balance');
      fireEvent.change(screen.getByTestId('loyalty-points'), { target: { value: '100' } });
      fireEvent.click(screen.getByTestId('loyalty-apply'));
      expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_cap');
    });
  });

  it('a code provider without cashier sending only offers Enter code, with app copy only', async () => {
    const props = { onCustomer: vi.fn(), onDiscount: vi.fn(), onPayload: vi.fn() };
    render(
      <LoyaltyRedeemPanel invoice="INV-1" billTotal={500} api={makeApi()} capabilities={{ ...LEGACY_CAPABILITIES, code_channels: ['app'] }} {...props} />,
    );
    await toMember();
    expect(screen.queryByTestId('loyalty-send-code')).toBeNull();
    expect(screen.getByTestId('loyalty-enter-code')).toBeTruthy();
    expect(screen.getByTestId('loyalty-ask-code').textContent).toBe('loyalty.ask_code_from:{"sources":"loyalty.source_app"}');
  });

  it('CODE_INVALID shows its reason', async () => {
    setup(makeApi({ quote: vi.fn(async () => { throw new LoyaltyError('CODE_INVALID', 'x', 'CODE_EXPIRED'); }) }));
    await toCode();
    fireEvent.paste(screen.getByTestId('loyalty-code-0'), { clipboardData: { getData: () => '123456' } });
    expect((await screen.findByTestId('loyalty-error')).textContent).toBe('loyalty.error_code_expired');
  });

  describe('an answer of Find belongs to the number it was asked for (R22-1)', () => {
    const find = () => {
      let answer = (_found: boolean) => {};
      const api = makeApi({
        lookup: vi.fn(() => new Promise<any>((resolve) => {
          answer = (found) => resolve({ found, customer: 'CUST-1', name: 'Asha', has_points: true });
        })),
      });
      const props = { onCustomer: vi.fn(), onDiscount: vi.fn(), onPayload: vi.fn(), invoice: 'INV-1', billTotal: 500, api };
      const onMember = vi.fn();
      const sheet = {
        start: { mode: 'find' as const, phone: '0500000001', name: '', member: null },
        onDone: vi.fn(), onBusy: vi.fn(), onMember, onApplied: vi.fn(), onStatus: vi.fn(),
      };
      const view = render(<LoyaltyRedeemPanel {...props} customer="WALK-IN" sheet={sheet} />);
      fireEvent.click(screen.getByText('loyalty.find'));
      const settle = () => act(async () => answer(true));
      const nobody = () => {
        expect(screen.queryByTestId('loyalty-member')).toBeNull();
        expect(props.onCustomer).not.toHaveBeenCalled();
        expect(onMember.mock.calls.filter(([m]) => m)).toEqual([]);
      };
      return { ...props, onMember, sheet, view, settle, nobody };
    };

    it('locks the number while it is asked, and reports the member with it', async () => {
      const { onMember, settle } = find();
      expect(screen.getByLabelText('loyalty.phone_label')).toHaveAttribute('readonly');
      await settle();
      expect(onMember).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Asha' }), '0500000001');
    });

    it('drops it when the number was changed meanwhile', async () => {
      const { settle, nobody } = find();
      fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '0500000002' } });
      await settle();
      nobody();
    });

    it('drops it when the customer of the bill was changed meanwhile', async () => {
      const { view, settle, nobody, onMember: _m, ...props } = find();
      view.rerender(<LoyaltyRedeemPanel {...props} customer="OTHER" />);
      await settle();
      nobody();
    });
  });
});
