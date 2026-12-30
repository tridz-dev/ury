import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PaymentDialog from './PaymentDialog';

const posts: Array<{ method: string; args: any }> = [];

vi.mock('../store/pos-store', () => {
  const store = { currency: 'AED', paymentModes: ['Cash'], fetchPaymentModes: () => {}, posProfile: { enable_discount: 1, enable_payment_without_printing: 0 } };
  return { usePOSStore: () => store };
});
vi.mock('../lib/print', () => ({ printOrder: vi.fn() }));
vi.mock('@ury/core', () => ({
  formatCurrency: (amount: number, cur?: string) => `${cur || 'Rs.'} ${Number(amount).toFixed(2)}`,
  parseFrappeError: (err: any, fallback: string) => err?.message || fallback,
  call: {
    get: vi.fn(async (method: string, args: any) => {
      posts.push({ method, args });
      if (method.endsWith('get_payment_totals')) {
        // Without a discount type the server keeps the loyalty discount already on the draft
        const kept = !('discountType' in args);
        return { message: { subtotal: 200, discount: kept ? 50 : 0, payable: kept ? 150 : 200 } };
      }
      return { message: { discount_amount: 50, rounded_total: 150, grand_total: 150 } };
    }),
    post: vi.fn(async (method: string, args: any) => {
      posts.push({ method, args });
      const loyalty: Record<string, unknown> = {
        lookup: { found: true, customer: 'CUST-1', member_id: 'M-1', name: 'Asha', tier: 'Gold', has_points: true },
        send_code: { sent: true, channel: 'SMS', expires_in: 300 },
        verify_code: { ok: true, redeem_token: 'tok', balance: 400, point_value: 0.25, min_points: 0, max_points: 400 },
        apply_points: { ok: true, discount_amount: 50, hold_id: 'H-9' },
      };
      const key = method.split('.').pop()!;
      if (method.startsWith('urysquare.')) return { message: loyalty[key] };
      return { message: { name: 'INV001', status: 'Submitted' } };
    }),
  },
}));
vi.mock('@ury/ui', () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Input: ({ variant: _v, size: _s, ...props }: any) => <input {...props} />,
  Checkbox: ({ size: _s, ...props }: any) => <input type="checkbox" {...props} />,
  Dialog: ({ children, open }: any) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: any) => <div>{children}</div>,
  showToast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../i18n', () => ({
  t: (key: string) => key,
  getActiveLanguage: () => 'en',
  getActiveDirection: () => 'ltr',
}));

const dialog = () => (
  <PaymentDialog
    order={{ invoice_printed: '1' }}
    onClose={vi.fn()}
    grandTotal={200}
    roundedTotal={200}
    invoice="INV001"
    customer="WALK-IN"
    posProfile="POS001"
    table={null}
    cashier="user1"
    owner="user1"
    fetchOrders={vi.fn().mockResolvedValue(undefined)}
    clearSelectedOrder={vi.fn()}
  />
);

const pay = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^payment.pay_button/ }));
  await waitFor(() => expect(posts.some((p) => p.method.endsWith('make_invoice'))).toBe(true));
  return posts.find((p) => p.method.endsWith('make_invoice'))!.args;
};

describe('PaymentDialog loyalty', () => {
  beforeEach(() => {
    posts.length = 0;
    (window as any).frappe = { boot: { ury_pos_loyalty: true } };
  });
  afterEach(() => {
    (window as any).frappe = undefined;
  });

  it('sends the member customer, loyalty hold and no cashier discount to make_invoice', async () => {
    render(dialog());
    fireEvent.click(screen.getByTestId('loyalty-open'));
    fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByText('loyalty.find'));
    fireEvent.click(await screen.findByTestId('loyalty-send-code'));
    fireEvent.paste(await screen.findByTestId('loyalty-code-0'), { clipboardData: { getData: () => '123456' } });
    fireEvent.change(await screen.findByTestId('loyalty-points'), { target: { value: '200' } });
    // amounts are in the POS profile currency, never a hard-coded rupee
    expect(screen.getByText('AED 100.00')).toBeTruthy(); // 400 points x 0.25
    fireEvent.click(screen.getByTestId('loyalty-apply'));
    const line = await screen.findByTestId('payment-panel-discount');
    // the draft is re-read after the apply, and the line says where the discount came from
    await waitFor(() => expect(line.textContent).toContain('payment.loyalty_points'));
    expect(posts.some((p) => p.method === 'frappe.client.get_value' && p.args.filters.name === 'INV001')).toBe(true);
    const args = await pay();
    expect(args.customer).toBe('CUST-1');
    expect(args.additionalDiscount).toBeNull();
    expect(args.extension_payload).toEqual({ pos_loyalty: { hold_id: 'H-9', points: 200, member_id: 'M-1' } });
  });

  it('holds Pay while loyalty is mid-flow; Cancel loyalty restores the customer and Pay', async () => {
    render(dialog());
    const payBtn = () => screen.getByRole('button', { name: /^payment.pay_button/ }) as HTMLButtonElement;
    expect(screen.queryByTestId('pay-loyalty-hint')).toBeNull();
    fireEvent.click(screen.getByTestId('loyalty-open'));
    fireEvent.change(screen.getByLabelText('loyalty.phone_label'), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByText('loyalty.find'));
    await screen.findByTestId('loyalty-member');
    // the panel reports mid-flow from an effect: wait for the dialog to re-render rather than reading it synchronously
    expect((await screen.findByTestId('pay-loyalty-hint')).textContent).toBe('payment.finish_loyalty');
    await waitFor(() => expect(payBtn().disabled).toBe(true));
    fireEvent.click(screen.getByTestId('loyalty-cancel'));
    await waitFor(() => expect(screen.queryByTestId('pay-loyalty-hint')).toBeNull());
    await waitFor(() => expect(payBtn().disabled).toBe(false));
    const args = await pay();
    expect(args.customer).toBe('WALK-IN');
  });

  it('shows no loyalty action for a lookup-only captain', () => {
    (window as any).frappe = { boot: { ury_pos_loyalty: { lookup_only: true } } };
    render(dialog());
    expect(screen.queryByTestId('loyalty-open')).toBeNull();
  });

  it('shows no loyalty action without the boot flag', () => {
    (window as any).frappe = undefined;
    render(dialog());
    expect(screen.queryByTestId('loyalty-open')).toBeNull();
  });
});
