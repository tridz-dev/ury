import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { call } from '@ury/core';
import PaymentDialog from './PaymentDialog';
import { printOrder } from '../lib/print';

const store = vi.hoisted(() => ({ profile: {} as Record<string, unknown> }));
const sent: string[] = [];
const server = { payable: 184, paid_online: 184 as number | undefined };

vi.mock('../store/pos-store', () => {
  const fetchPaymentModes = () => {};
  const paymentModes = ['Cash', 'Credit Card'];
  return { usePOSStore: () => ({ paymentModes, fetchPaymentModes, posProfile: store.profile }) };
});
vi.mock('../lib/print', () => ({ printOrder: vi.fn() }));
vi.mock('@ury/core', () => ({
  formatCurrency: (n: number) => `AED ${n}`,
  parseFrappeError: (err: any, fallback: string) => err?.message || fallback,
  call: { get: vi.fn(), post: vi.fn() },
}));
vi.mock('@ury/ui', () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Input: ({ variant: _v, size: _s, ...props }: any) => <input {...props} />,
  Dialog: ({ children }: any) => <div>{children}</div>,
  DialogContent: ({ children }: any) => <div>{children}</div>,
  cn: (...c: any[]) => c.filter(Boolean).join(' '),
  showToast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../i18n', () => ({ t: (key: string, params?: any) => (params ? `${key} ${JSON.stringify(params)}` : key) }));

const open = (props: Record<string, unknown> = {}) =>
  render(
    <PaymentDialog
      order={{ invoice_printed: 1 }}
      onClose={vi.fn()}
      invoice="INV001"
      customer="Guest"
      posProfile="POS001"
      table={null}
      cashier="c"
      owner="c"
      fetchOrders={vi.fn().mockResolvedValue(undefined)}
      clearSelectedOrder={vi.fn()}
      {...props}
    />
  );
const bodies = (method: string) =>
  vi.mocked(call.post).mock.calls.filter(([m]) => String(m).endsWith(`.${method}`)).map(([, body]) => body as any);
const button = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  sent.length = 0;
  store.profile = { enable_discount: 1, enable_payment_without_printing: 1, print_format: 'POS' };
  server.payable = 184;
  server.paid_online = 184;
  vi.mocked(call.get).mockImplementation(async (_m: string, params: any) => {
    // A bill with a saved 16 discount: asking without a discount but with a type takes it off.
    const cleared = 'discountType' in params && !params.additionalDiscount;
    const discount = cleared ? 0 : 16;
    return { message: { subtotal: server.payable + 16, discount, payable: server.payable + 16 - discount, paid_online: server.paid_online } } as any;
  });
  vi.mocked(call.post).mockImplementation(async (m: string) => {
    sent.push(m.split('.').pop()!);
    return { message: {} } as any;
  });
  vi.mocked(printOrder).mockImplementation(async () => {
    sent.push('print');
    return 'qz';
  });
});

const REQUEST = { cashier: 'c', customer: 'Guest', invoice: 'INV001', owner: 'c', pos_profile: 'POS001', table: null };

describe('bill already paid online', () => {
  it('asks for nothing and closes with no payments, after printing', async () => {
    open();
    const close = await screen.findByRole('button', { name: 'paid_online.close_bill' });
    expect(screen.getByTestId('prepaid-covered').textContent).toContain('paid_online.nothing_to_collect {"amount":"AED 184"}');
    expect(screen.queryByPlaceholderText('payment.amount_placeholder')).toBeNull();
    expect(screen.queryByText('payment.apply_discount')).toBeNull();
    fireEvent.click(close);
    await waitFor(() => expect(sent).toEqual(['make_invoice', 'print', 'submit_order_invoice']));
    expect(bodies('make_invoice')).toEqual([{ ...REQUEST, payments: [], submit_invoice: 0 }]);
  });

  it('closes directly when Print is off', async () => {
    open();
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(await screen.findByRole('button', { name: 'paid_online.close_bill' }));
    await waitFor(() => expect(sent).toEqual(['make_invoice']));
    expect(bodies('make_invoice')).toEqual([{ ...REQUEST, payments: [], submit_invoice: 1 }]);
  });

  it('sends the saved discount back so the server keeps it', async () => {
    open({ discountAmount: 16 });
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(await screen.findByRole('button', { name: 'paid_online.close_bill' }));
    await waitFor(() => expect(sent).toEqual(['make_invoice']));
    expect(bodies('make_invoice')).toEqual([
      { ...REQUEST, additionalDiscount: 16, discountType: 'amount', payments: [], submit_invoice: 1 },
    ]);
  });

  it('leaves the discount alone on a profile without discounts, where the server refuses any value', async () => {
    store.profile = { enable_discount: 0, enable_payment_without_printing: 1 };
    open({ discountAmount: 16 });
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(await screen.findByRole('button', { name: 'paid_online.close_bill' }));
    await waitFor(() => expect(sent).toEqual(['make_invoice']));
    expect(bodies('make_invoice')).toEqual([{ ...REQUEST, payments: [], submit_invoice: 1 }]);
  });

  // The server takes cash above the rest as change, so only the screen can prevent this one.
  it('never sends the full total in cash when part of it is paid online while the window is open', async () => {
    server.payable = 204;
    server.paid_online = 0;
    open();
    fireEvent.click(await screen.findByRole('checkbox'));
    await waitFor(() => expect(button(/pay_button/)).not.toBeDisabled());
    server.paid_online = 184;
    fireEvent.click(button(/pay_button/));
    expect(await screen.findByText('paid_online.just_paid')).toBeInTheDocument();
    expect(call.post).not.toHaveBeenCalled();
    await waitFor(() => expect(button(/pay_button.*AED 20"/)).not.toBeDisabled());
    fireEvent.click(button(/pay_button/));
    await waitFor(() => expect(sent).toEqual(['make_invoice']));
    expect(bodies('make_invoice')[0].payments).toEqual([{ mode_of_payment: 'Cash', amount: 20 }]);
  });

  it('asks for the rest only when items were added', async () => {
    server.payable = 204;
    open();
    expect((await screen.findByTestId('prepaid-part')).textContent).toContain('"left":"AED 20"');
    await waitFor(() => expect((screen.getAllByPlaceholderText('payment.amount_placeholder')[0] as HTMLInputElement).value).toBe('20'));
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(button(/pay_button/)).not.toBeDisabled());
    fireEvent.click(button(/pay_button.*AED 20"/));
    await waitFor(() => expect(sent).toEqual(['make_invoice']));
    expect(bodies('make_invoice')).toEqual([
      { ...REQUEST, payments: [{ mode_of_payment: 'Cash', amount: 20 }], submit_invoice: 1 },
    ]);
  });

  it('sends nothing when more was paid than the bill asks for', async () => {
    server.payable = 160;
    open();
    expect((await screen.findByTestId('prepaid-over')).textContent).toContain('"refund":"AED 24"');
    const pay = button(/pay_button/);
    expect(pay).toBeDisabled();
    fireEvent.click(pay);
    expect(call.post).not.toHaveBeenCalled();
  });

  it('sends nothing when the guest pays online while the window is open, and shows the new state', async () => {
    server.paid_online = 0;
    open();
    await waitFor(() => expect(button(/pay_button.*AED 200"/)).not.toBeDisabled());
    server.paid_online = 184;
    fireEvent.click(button(/pay_button/));
    expect(await screen.findByText('paid_online.just_paid')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'paid_online.close_bill' })).toBeInTheDocument();
    expect(call.post).not.toHaveBeenCalled();
  });

  it.each([
    ['the reply does not say what was paid', () => { server.paid_online = undefined; }],
    ['the check fails', () => { vi.mocked(call.get).mockRejectedValue(new Error('Offline')); }],
  ])('never enables Pay when %s', async (_n, arrange) => {
    arrange();
    open();
    const retry = await screen.findByRole('button', { name: 'common.try_again' });
    expect(button(/pay_button/)).toBeDisabled();
    expect(retry).toBeInTheDocument();
  });

  it('sends nothing when the check before Pay fails', async () => {
    server.paid_online = 0;
    open();
    await waitFor(() => expect(button(/pay_button/)).not.toBeDisabled());
    vi.mocked(call.get).mockRejectedValue(new Error('Offline'));
    fireEvent.click(button(/pay_button/));
    expect(await screen.findByText('Offline')).toBeInTheDocument();
    expect(button(/pay_button/)).toBeDisabled();
    expect(call.post).not.toHaveBeenCalled();
  });

  it('sends one request for a double press', async () => {
    open();
    fireEvent.click(await screen.findByRole('checkbox'));
    const close = await screen.findByRole('button', { name: 'paid_online.close_bill' });
    fireEvent.click(close);
    fireEvent.click(close);
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(bodies('make_invoice')).toHaveLength(1);
  });
});
