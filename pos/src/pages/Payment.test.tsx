import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { call } from '@ury/core';
import { showToast } from '@ury/ui';
import Payment from './Payment';
import PaymentDialog from '../components/PaymentDialog';
import { printOrder } from '../lib/print';

/* A small stand-in for the server: one bill, its discount, its points and what was paid online. */
const server = vi.hoisted(() => ({
  bill: {} as Record<string, any>,
  subtotal: 125,
  paid_online: 0 as number | undefined,
  points: 0,
  posts: [] as Array<{ method: string; body: any }>,
}));
const env = vi.hoisted(() => ({
  profile: {} as Record<string, any>,
  modes: ['Cash', 'Credit Card', 'Bank'],
  user: null as null | { name: string; roles: string[] },
  selectedOrder: null as any,
}));

vi.mock('../store/pos-store', () => {
  const fetchPaymentModes = () => {};
  return { usePOSStore: () => ({ paymentModes: env.modes, fetchPaymentModes, posProfile: env.profile, currency: 'AED' }) };
});
vi.mock('../store/root-store', () => {
  const useRootStore = (select: (s: any) => unknown) => select({ user: env.user });
  useRootStore.getState = () => ({ selectedOrder: env.selectedOrder, clearSelectedOrder: () => { env.selectedOrder = null; } });
  useRootStore.setState = (next: any) => Object.assign(env, next);
  return { useRootStore };
});
vi.mock('../lib/print', () => ({ printOrder: vi.fn() }));
vi.mock('@ury/core', async (original) => ({
  ...(await original<typeof import('@ury/core')>()),
  call: { get: vi.fn(), post: vi.fn() },
}));

vi.spyOn(showToast, 'success').mockReturnValue(undefined as never);
vi.spyOn(showToast, 'error').mockReturnValue(undefined as never);

const last = (method: string) => method.split('.').pop();
const makeInvoice = () => server.posts.filter((p) => p.method === 'make_invoice').map((p) => p.body);
const sequence = () => server.posts.map((p) => p.method);

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(server, { subtotal: 125, paid_online: 0, points: 0, posts: [] });
  server.bill = {
    name: 'INV-1', docstatus: 0, customer: 'Walk-in', customer_name: 'Walk-in', order_type: 'Take Away',
    restaurant_table: null, invoice_printed: 1, additional_discount_percentage: 0, discount_amount: 0, total: 125,
    items: [{ name: 'r1', item_name: 'Biryani', qty: 1, amount: 125 }],
    taxes: [{ description: 'VAT 5%', included_in_print_rate: 1, tax_amount: 5.95, tax_amount_after_discount_amount: 5.95 }],
  };
  env.profile = {
    name: 'Main', cashier: 'cashier@x', print_format: 'POS', enable_discount: 1, max_discount_percentage: 20,
    enable_payment_without_printing: 1, role_allowed_for_billing: [{ role: 'URY Cashier' }],
  };
  env.modes = ['Cash', 'Credit Card', 'Bank'];
  env.user = { name: 'cashier@x', roles: ['URY Cashier'] };
  env.selectedOrder = null;
  (window as any).frappe = undefined;

  vi.mocked(call.get).mockImplementation((async (method: string, args: any) => {
    switch (last(method)) {
      case 'get':
        return { message: { ...server.bill } };
      case 'get_value':
        return { message: { discount_amount: server.bill.discount_amount } };
      case 'get_payment_totals': {
        let discount = Number(server.bill.discount_amount) || 0;
        if (args.additionalDiscount) {
          discount = args.discountType === 'amount' ? args.additionalDiscount : (server.subtotal * args.additionalDiscount) / 100;
        } else if ('discountType' in args) discount = 0;
        const bill_total = server.subtotal - discount;
        return {
          message: {
            subtotal: server.subtotal, discount, bill_total, loyalty: server.points, loyalty_points: server.points * 10,
            payable: bill_total - server.points, paid_online: server.paid_online,
          },
        };
      }
      default:
        return { message: null };
    }
  }) as any);
  vi.mocked(call.post).mockImplementation((async (method: string, body: any) => {
    const name = last(method)!;
    if (method.startsWith('ury.loyalty.api.')) {
      if (name === 'apply') server.points = 20;
      return {
        message: {
          status: { applied: false },
          lookup: { found: true, customer: 'MEMBER', member_id: 'M1', name: 'Asha', has_points: true },
          quote: { ok: true, balance: 500, point_value: 0.1, min_points: 0, max_points: 500, step: 1 },
          apply: { ok: true, points: 200, amount: 20, redeem_mode: 'tender', hold_id: null },
        }[name],
      };
    }
    server.posts.push({ method: name, body });
    return { message: {} };
  }) as any);
  vi.mocked(printOrder).mockImplementation(async () => {
    server.posts.push({ method: 'print', body: null });
    server.bill.invoice_printed = 1;
    return 'network';
  });
});
afterEach(() => {
  (window as any).frappe = undefined;
});

const Address = () => <p data-testid="address">{useLocation().search}</p>;
const openPage = async (state?: unknown) => {
  const view = render(
    <MemoryRouter initialEntries={['/orders', { pathname: '/orders/INV-1/pay', state }]}>
      <Routes>
        <Route path="/orders/:invoice/pay" element={<Payment />} />
        <Route path="/orders" element={<><p>Orders page</p><Address /></>} />
        <Route path="/tables" element={<p>Tables page</p>} />
        <Route path="/register" element={<p>Register page</p>} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByRole('region', { name: 'Bill' });
  return view;
};
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const ready = (name: string | RegExp) =>
  waitFor(() => {
    expect(button(name)).toBeEnabled();
    return button(name);
  });
const press = async (name: string | RegExp) => {
  fireEvent.click(await ready(name));
};
/** Taps are ignored just after the button has changed. */
const afterChange = () => new Promise((resolve) => setTimeout(resolve, 650));
const settle = (n = 1) => waitFor(() => expect(makeInvoice()).toHaveLength(n));
const noPrint = () => fireEvent.click(screen.getByRole('checkbox'));

/* The dialog as Orders opens it, for the comparison below. */
const openDialog = () => {
  const { bill } = server;
  render(
    <PaymentDialog
      order={{ invoice_printed: bill.invoice_printed }}
      onClose={() => {}}
      invoice={bill.name}
      customer={bill.customer}
      posProfile="Main"
      table={bill.restaurant_table}
      cashier="cashier@x"
      owner="cashier@x"
      fetchOrders={async () => {}}
      clearSelectedOrder={() => {}}
      discountPercentage={bill.additional_discount_percentage}
      discountAmount={bill.discount_amount}
    />
  );
};
const dialogAmounts = () => screen.getAllByPlaceholderText('Amount') as HTMLInputElement[];
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const dialogPay = async () => press(/^Pay /);
const dialogReady = () => waitFor(() => expect(dialogAmounts()[0].value).not.toBe(''));

const redeemPoints = async () => {
  fireEvent.click(await screen.findByTestId('loyalty-open'));
  type(screen.getByLabelText(/phone/i), '501234567');
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  fireEvent.click(await screen.findByTestId('loyalty-use-points'));
  type(await screen.findByTestId('loyalty-points'), '200');
  fireEvent.click(screen.getByTestId('loyalty-apply'));
  await screen.findByTestId('payment-loyalty-row');
};
const withLoyalty = () => {
  (window as any).frappe = {
    boot: {
      ury_pos_loyalty: {
        method_root: 'ury.loyalty.api',
        capabilities: { provider_label: 'Points', redeem_mode: 'tender', redeem_requires_code: false, code_channels: [], step: 1 },
      },
    },
  };
};

interface Case {
  name: string;
  setup?: () => void;
  dialog: () => Promise<void>;
  page: () => Promise<void>;
  payments: Array<{ mode_of_payment: string; amount: number }>;
}
const applyInDialog = async (kind: '%' | 'Amount', value: string) => {
  fireEvent.click(screen.getByRole('button', { name: kind }));
  type(screen.getByPlaceholderText(kind === '%' ? 'Enter %' : 'Enter amount'), value);
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
};
const applyInPage = async (kind: 'Percentage' | 'Amount', value: string) => {
  fireEvent.click(await ready('Add: Discount'));
  const sheet = within(screen.getByRole('dialog'));
  fireEvent.click(sheet.getByRole('radio', { name: kind }));
  type(sheet.getByRole('spinbutton'), value);
  fireEvent.click(sheet.getByRole('button', { name: 'Apply' }));
};

const CASES: Case[] = [
  { name: 'cash, exact', dialog: async () => {}, page: async () => {}, payments: [{ mode_of_payment: 'Cash', amount: 125 }] },
  {
    name: 'cash with change',
    dialog: async () => { type(dialogAmounts()[0], '200'); },
    page: async () => { fireEvent.click(await ready('200')); },
    payments: [{ mode_of_payment: 'Cash', amount: 200 }],
  },
  {
    name: 'card in full',
    dialog: async () => { type(dialogAmounts()[0], ''); type(dialogAmounts()[1], '125'); },
    page: async () => { fireEvent.click(screen.getByRole('radio', { name: 'Credit Card' })); },
    payments: [{ mode_of_payment: 'Credit Card', amount: 125 }],
  },
  {
    name: 'split',
    dialog: async () => { type(dialogAmounts()[0], '25'); type(dialogAmounts()[1], '100'); },
    page: async () => {
      fireEvent.click(await ready('Split payment'));
      type(screen.getByLabelText('Credit Card'), '100');
      fireEvent.click(button('Rest here: Cash'));
    },
    payments: [{ mode_of_payment: 'Cash', amount: 25 }, { mode_of_payment: 'Credit Card', amount: 100 }],
  },
  {
    name: 'percentage discount',
    dialog: async () => { await applyInDialog('%', '10'); await waitFor(() => expect(dialogAmounts()[0].value).toBe('112.5')); },
    page: async () => { await applyInPage('Percentage', '10'); await ready(/^Pay .*112.5/); },
    payments: [{ mode_of_payment: 'Cash', amount: 112.5 }],
  },
  {
    name: 'amount discount',
    dialog: async () => { await applyInDialog('Amount', '15'); await waitFor(() => expect(dialogAmounts()[0].value).toBe('110')); },
    page: async () => { await applyInPage('Amount', '15'); await ready(/^Pay .*110/); },
    payments: [{ mode_of_payment: 'Cash', amount: 110 }],
  },
  {
    name: 'a discount already on the bill',
    setup: () => { server.bill.discount_amount = 25; },
    dialog: async () => {},
    page: async () => {},
    payments: [{ mode_of_payment: 'Cash', amount: 100 }],
  },
  {
    name: 'points',
    setup: withLoyalty,
    dialog: async () => { await redeemPoints(); await waitFor(() => expect(dialogAmounts()[0].value).toBe('105')); },
    page: async () => { await redeemPoints(); await ready(/^Pay .*105/); },
    payments: [{ mode_of_payment: 'Cash', amount: 105 }],
  },
  {
    name: 'a table bill',
    setup: () => { server.bill.restaurant_table = 'T2'; server.bill.order_type = 'Dine In'; },
    dialog: async () => {},
    page: async () => {},
    payments: [{ mode_of_payment: 'Cash', amount: 125 }],
  },
];

describe('sends the same requests as the dialog', () => {
  it.each(CASES.flatMap((c) => [true, false].map((print) => ({ ...c, print, title: `${c.name}, ${print ? 'printing' : 'not printing'}` }))))(
    '$title',
    async ({ setup, dialog, page, payments, print }) => {
      setup?.();
      openDialog();
      await dialogReady();
      await dialog();
      if (!print) noPrint();
      await dialogPay();
      await settle();
      await waitFor(() => expect(sequence()).toEqual(print ? ['make_invoice', 'print', 'submit_order_invoice'] : ['make_invoice']));
      const before = server.posts;
      expect(before[0].body.payments).toEqual(payments);

      cleanup();
      server.posts = [];
      server.points = 0;
      await openPage();
      await ready(/^Pay /);
      await page();
      if (!print) noPrint();
      await press(/^Pay /);
      await screen.findByRole('button', { name: 'New order' });
      expect(server.posts).toEqual(before);
    }
  );
});

describe('paying', () => {
  it('takes card in full with one tap plus Pay', async () => {
    await openPage();
    noPrint();
    await ready(/^Pay /);
    fireEvent.click(screen.getByRole('radio', { name: 'Credit Card' }));
    fireEvent.click(button(/^Pay /));
    await settle();
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: 'Credit Card', amount: 125 }]);
  });

  it('shows the change on the way and after, and stays until the cashier leaves', async () => {
    await openPage();
    noPrint();
    fireEvent.click(await ready('200'));
    expect(screen.getByTestId('payment-change')).toHaveTextContent('75');
    await press(/^Pay .*125/); // the amount due, not the amount received
    expect(await screen.findByTestId('payment-change-due')).toHaveTextContent('75');
    expect(screen.getByRole('heading')).toHaveTextContent(/Paid .*125/);
    expect(showToast.success).not.toHaveBeenCalled(); // the page says it
    fireEvent.click(button('New order'));
    expect(await screen.findByText('Register page')).toBeInTheDocument();
  });

  it('does not close a short bill', async () => {
    await openPage();
    await ready(/^Pay /);
    expect(button('Exact')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('payment-change')).toBeNull(); // nothing to give back
    type(screen.getByLabelText('Cash received'), '100');
    expect(button('Exact')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('payment-remaining')).toHaveTextContent(/payment\.still_to_pay_label.*25$/);
    expect(screen.queryByTestId('payment-change')).toBeNull();
    expect(button(/^Pay .*125/)).toBeDisabled();
    expect(screen.getByText(/25 still to pay/)).toBeInTheDocument();
    fireEvent.click(button(/^Pay /));
    expect(server.posts).toEqual([]);
  });

  it('keeps an amount the cashier typed when the total changes', async () => {
    await openPage();
    await ready(/^Pay /);
    type(screen.getByLabelText('Cash received'), '150');
    await applyInPage('Percentage', '20');
    await ready(/^Pay .*100/);
    expect(screen.getByLabelText('Cash received')).toHaveValue(150);
    expect(screen.getByTestId('payment-change')).toHaveTextContent('50');
  });

  it('sends one request for a double press and locks Back meanwhile', async () => {
    let answer = () => {};
    vi.mocked(call.post).mockImplementation(((method: string, body: any) => {
      server.posts.push({ method: last(method)!, body });
      return new Promise((resolve) => { answer = () => resolve({ message: {} }); });
    }) as any);
    await openPage();
    noPrint();
    const pay = await ready(/^Pay /);
    act(() => {
      pay.click();
      pay.click(); // before the button is disabled
    });
    await settle();
    expect(button('Back')).toBeDisabled();
    expect(screen.getByText('Do not close this page.')).toBeInTheDocument();
    answer();
    await screen.findByRole('button', { name: 'New order' });
    expect(makeInvoice()).toHaveLength(1);
  });

  it('refuses a discount above the limit', async () => {
    await openPage();
    await applyInPage('Percentage', '25');
    expect(screen.getByRole('alert')).toHaveTextContent('Discount is above the limit of 20%');
  });
});

describe('printing', () => {
  it('prints first where the profile asks for it, then takes payment', async () => {
    env.profile.enable_payment_without_printing = 0;
    server.bill.invoice_printed = 0;
    env.selectedOrder = { name: 'INV-1', invoice_printed: 0 };
    await openPage();
    expect(screen.queryByRole('button', { name: /^Pay / })).toBeNull();
    expect(screen.getByTestId('print-first')).toBeInTheDocument();
    fireEvent.click(await ready('200')); // the method and the cash can be chosen before the print
    await press('Print bill');
    await ready(/^Pay /);
    expect(sequence()).toEqual(['print']);
    expect(env.selectedOrder.invoice_printed).toBe(1);
    expect(screen.queryByTestId('print-first')).toBeNull();
    expect(screen.getByText(/^\. Pay .*125/).closest('[role=status]')).not.toBeNull(); // read out: the button has changed
    await afterChange();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0].submit_invoice).toBe(1);
  });

  it('a double tap on Print bill does not pay', async () => {
    env.profile.enable_payment_without_printing = 0;
    server.bill.invoice_printed = 0;
    await openPage();
    await press('Print bill');
    // The same button is Pay now, under the finger.
    fireEvent.click(await ready(/^Pay /));
    await new Promise((resolve) => setTimeout(resolve, 300));
    fireEvent.click(button(/^Pay /));
    expect(sequence()).toEqual(['print']);
    await new Promise((resolve) => setTimeout(resolve, 400));
    fireEvent.click(button(/^Pay /));
    await settle();
  });

  it('a double tap on Pay does not pay a total that has just changed', async () => {
    await openPage();
    noPrint();
    await ready(/^Pay .*125/);
    server.subtotal = 150;
    fireEvent.click(button(/^Pay .*125/));
    fireEvent.click(await ready(/^Pay .*150/));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.posts).toEqual([]);
    await afterChange();
    fireEvent.click(button(/^Pay .*150/));
    await settle();
  });

  it('says payment was not taken when printing fails, and can print again', async () => {
    vi.mocked(printOrder).mockRejectedValueOnce(new Error('Paper out'));
    await openPage();
    await press(/^Pay /);
    expect(await screen.findByRole('alert')).toHaveTextContent('Print failed: Paper out Payment was not taken.');
    expect(showToast.error).not.toHaveBeenCalled(); // said once, in the page
    expect(sequence()).toEqual(['make_invoice']);
    await press('Try printing again');
    await waitFor(() => expect(sequence()).toEqual(['make_invoice', 'print']));
    await ready(/^Pay /);
    await afterChange();
    await press(/^Pay /); // already on paper: submits directly
    await settle(2);
    expect(makeInvoice()[1].submit_invoice).toBe(1);
  });
});

describe('loyalty sheet', () => {
  it('does not hold up Pay once it is closed', async () => {
    withLoyalty();
    await openPage();
    await ready(/^Pay /);
    fireEvent.click(screen.getByTestId('loyalty-open'));
    type(await screen.findByLabelText(/phone/i), '501234567');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    fireEvent.click(await screen.findByTestId('loyalty-use-points'));
    await screen.findByTestId('loyalty-points');
    await waitFor(() => expect(screen.getByRole('button', { name: /^Pay /, hidden: true })).toBeDisabled());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    noPrint();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: 'Cash', amount: 125 }]);
  });
});

describe('already paid online', () => {
  it('shows closing as the second step while the bill must be printed first', async () => {
    env.profile.enable_payment_without_printing = 0;
    server.bill.invoice_printed = 0;
    server.paid_online = 125;
    await openPage();
    expect(await ready('1 Print bill')).toBeInTheDocument();
    expect(button('2 Close bill')).toBeDisabled();
    fireEvent.click(button('1 Print bill'));
    fireEvent.click(await ready('Close bill'));
    expect(sequence()).toEqual(['print']);
    await afterChange();
    fireEvent.click(button('Close bill'));
    await settle();
    expect(makeInvoice()[0].payments).toEqual([]);
  });

  it.each([true, false])('closes a covered bill with no payments (printing: %s)', async (print) => {
    server.subtotal = 184;
    server.paid_online = 184;
    await openPage();
    const close = await ready('Close bill');
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByTestId('payment-discount-row')).toBeNull();
    expect(screen.getByTestId('payment-to-pay')).toHaveTextContent('0');
    if (!print) noPrint();
    fireEvent.click(close);
    expect(await screen.findByRole('heading', { name: 'Bill closed. Paid online.' })).toBeInTheDocument();
    expect(sequence()).toEqual(print ? ['make_invoice', 'print', 'submit_order_invoice'] : ['make_invoice']);
    expect(makeInvoice()[0]).toEqual({
      cashier: 'cashier@x', customer: 'Walk-in', invoice: 'INV-1', owner: 'cashier@x', payments: [],
      pos_profile: 'Main', table: null, submit_invoice: print ? 0 : 1,
    });
  });

  it('sends the saved discount back when closing', async () => {
    server.subtotal = 200;
    server.bill.discount_amount = 16;
    server.paid_online = 184;
    await openPage();
    noPrint();
    await press('Close bill');
    await settle();
    expect(makeInvoice()[0]).toMatchObject({ additionalDiscount: 16, discountType: 'amount', payments: [] });
  });

  it('asks for exactly the rest', async () => {
    server.subtotal = 204;
    server.paid_online = 184;
    await openPage();
    noPrint();
    await ready(/^Pay .*20$/);
    expect(screen.getByTestId('payment-due')).toHaveTextContent(/20$/);
    expect(screen.queryByTestId('payment-discount-row')).toBeNull();
    fireEvent.click(button(/^Pay /));
    await settle();
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: 'Cash', amount: 20 }]);
  });

  it('sends nothing when more was paid than the bill asks for', async () => {
    server.subtotal = 160;
    server.paid_online = 184;
    await openPage();
    expect(await screen.findByText('paid_online.refund')).toBeInTheDocument();
    expect(screen.queryByTestId('payment-to-pay')).toBeNull(); // "Total to pay 0" would mislead
    expect(button('Close bill')).toBeDisabled();
    expect(server.posts).toEqual([]);
  });

  // The server takes cash above the rest as change, so only the screen can prevent this one.
  it('never sends the full total in cash when part of it is paid online while the page is open', async () => {
    server.subtotal = 204;
    await openPage();
    noPrint();
    fireEvent.click(await ready('250'));
    server.paid_online = 184;
    fireEvent.click(button(/^Pay .*204/));
    expect((await screen.findAllByText('The customer has just paid online.')).length).toBeGreaterThan(0);
    expect(server.posts).toEqual([]);
    await ready(/^Pay .*20$/);
    await afterChange();
    await press(/^Pay .*20$/);
    await settle();
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: 'Cash', amount: 20 }]);
  });

  it.each(['missing', 'failed'])('never enables Pay when the check is %s', async (how) => {
    if (how === 'missing') server.paid_online = undefined;
    else {
      const answer = vi.mocked(call.get).getMockImplementation()!;
      vi.mocked(call.get).mockImplementation(((m: string, a: any) =>
        last(m) === 'get_payment_totals' ? Promise.reject(new Error('Could not load the total.')) : answer(m, a)) as any);
    }
    await openPage();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(button(/^Pay/)).toBeDisabled();
    expect(retry).toBeInTheDocument();
  });
});

describe('nothing to collect', () => {
  // Bench case: that ERPNext accepts the line of 0 is read from its code, not run.
  it('closes a bill covered by points with one line of 0, and keeps the points removable', async () => {
    server.points = 125;
    withLoyalty();
    await openPage();
    await ready('Close bill');
    expect(screen.getByTestId('payment-due')).toHaveTextContent('payment.nothing_to_collect');
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByLabelText('Cash received')).toBeNull();
    expect(screen.getByTestId('payment-loyalty-row')).toBeInTheDocument();
    noPrint();
    fireEvent.click(button('Close bill'));
    await screen.findByRole('button', { name: 'New order' });
    expect(makeInvoice()).toHaveLength(1);
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: 'Cash', amount: 0 }]);
  });

  it('closes a fully discounted bill, and drops cash typed before the discount', async () => {
    env.profile.max_discount_percentage = 100;
    await openPage();
    noPrint();
    fireEvent.click(await ready('200'));
    await applyInPage('Percentage', '100');
    await press('Close bill');
    await settle();
    expect(makeInvoice()[0]).toMatchObject({ additionalDiscount: 100, discountType: 'percentage', payments: [{ mode_of_payment: 'Cash', amount: 0 }] });
    expect(await screen.findByRole('heading', { name: 'payment.closed' })).toBeInTheDocument();
  });

  it('cannot close it without any payment method', async () => {
    server.points = 125;
    env.modes = [];
    await openPage();
    await screen.findByText('payment.nothing_to_collect');
    expect(button('Close bill')).toBeDisabled();
  });
});

describe('the bill adds up', () => {
  const figures = () =>
    Array.from(screen.getByTestId('payment-to-pay').parentElement!.children).map((row) => row.textContent!.replace(/\u00a0/g, ' '));

  it('says tax in the prices is included, after the total', async () => {
    await openPage();
    await ready(/^Pay /);
    expect(figures()).toEqual([expect.stringMatching(/^Total to pay.*125$/), expect.stringMatching(/^payment.includes_tax.*5.95$/)]);
  });

  it('puts the included tax under the bill total, not under what is left to pay', async () => {
    server.paid_online = 100;
    await openPage();
    await ready(/^Pay /);
    expect(figures()).toEqual([
      expect.stringMatching(/^Bill total.*125$/),
      expect.stringMatching(/^payment.includes_tax.*5.95$/),
      expect.stringMatching(/^Paid online-.*100$/),
      expect.stringMatching(/^Total to pay.*25$/),
    ]);
  });

  it('adds tax that is on top of the prices, before the discount and the total', async () => {
    server.subtotal = 131.25;
    Object.assign(server.bill, {
      discount_amount: 31.25,
      taxes: [{ description: 'VAT 5%', included_in_print_rate: 0, tax_amount: 6.25, tax_amount_after_discount_amount: 4.76 }],
    });
    await openPage();
    await ready(/^Pay /);
    expect(figures()).toEqual([
      expect.stringMatching(/^Subtotal.*125$/),
      expect.stringMatching(/^VAT 5%.*6.25$/),
      expect.stringMatching(/^Discount-.*31.25$/),
      expect.stringMatching(/^Total to pay.*100$/),
    ]);
  });

  it('leaves the added tax out when it does not match the total, rather than show a wrong sum', async () => {
    server.subtotal = 140;
    server.bill.taxes[0].included_in_print_rate = 0;
    await openPage();
    await ready(/^Pay /);
    expect(figures()).toEqual([expect.stringMatching(/^Total to pay.*140$/)]);
  });

  it('adds up two merged bills, with one line per tax', async () => {
    server.subtotal = 250;
    server.bill.custom_merged_pos_invoice = 'INV-2';
    await openPage();
    await ready(/^Pay /);
    expect(screen.getAllByText('Biryani')).toHaveLength(2);
    expect(screen.getAllByTestId('payment-tax-included')).toHaveLength(1);
    expect(screen.getByTestId('payment-tax-included')).toHaveTextContent('11.9');
  });
});

describe('getting in and out', () => {
  it('says so when the bill was closed elsewhere', async () => {
    await openPage();
    await ready(/^Pay /);
    server.bill.docstatus = 1;
    vi.mocked(call.get).mockImplementation((async (m: string) => {
      if (last(m) === 'get') return { message: { ...server.bill } };
      throw new Error('already submitted');
    }) as any);
    fireEvent.click(button(/^Pay /));
    expect(await screen.findByText('This bill is already closed')).toBeInTheDocument();
    expect(server.posts).toEqual([]);
    fireEvent.click(button('Back to orders'));
    expect(await screen.findByText('Orders page')).toBeInTheDocument();
  });

  it('goes back to the orders with the bill selected', async () => {
    await openPage({ from: '/orders' });
    await press('Back');
    expect(await screen.findByTestId('address')).toHaveTextContent('?order=INV-1&status=Draft');
  });

  it('goes back to the tab the bill is in after it was printed here', async () => {
    env.profile.enable_payment_without_printing = 0;
    Object.assign(server.bill, { restaurant_table: 'T2', invoice_printed: 0 });
    const first = await openPage({ from: '/orders' });
    await press('Back');
    expect(await screen.findByTestId('address')).toHaveTextContent('status=Unbilled');
    first.unmount();
    await openPage({ from: '/orders' });
    await press('Print bill');
    await ready(/^Pay /);
    fireEvent.click(button('Back'));
    expect(await screen.findByTestId('address')).toHaveTextContent('status=Draft');
  });

  it('returns to the tables after paying a bill opened there', async () => {
    await openPage({ from: '/tables' });
    noPrint();
    await press(/^Pay /);
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    expect(await screen.findByText('Tables page')).toBeInTheDocument();
  });

  it('names dishes that did not reach the kitchen until dismissed', async () => {
    await openPage({ notSentToKitchen: ['Paneer', 'Dal'] });
    expect(screen.getByText(/Paneer, Dal/)).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText(/Paneer, Dal/)).toBeNull();
  });

  it.each([
    [['URY Captain'], []], // a profile that names no billing role limits nobody
    [['System Manager'], [{ role: 'URY Cashier' }]],
  ])('offers Pay to roles %j with billing roles %j', async (roles, allowed) => {
    env.user = { name: 'x', roles };
    env.profile.role_allowed_for_billing = allowed;
    await openPage();
    await ready(/^Pay /);
  });

  it('does not offer Pay to a role that cannot bill', async () => {
    env.user = { name: 'x', roles: ['URY Captain'] };
    await openPage();
    await waitFor(() => expect(screen.getByTestId('payment-due')).toHaveTextContent('125'));
    expect(screen.queryByRole('button', { name: /^Pay|Print bill|Close bill/ })).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('shows the message of a server refusal', async () => {
    const message = 'You are not allowed to take payment on this POS Profile.';
    vi.mocked(call.post).mockRejectedValue({ exc_type: 'PermissionError', _server_messages: JSON.stringify([JSON.stringify({ message })]) });
    await openPage();
    noPrint();
    await press(/^Pay /);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });
});
