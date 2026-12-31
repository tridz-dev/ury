import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { call } from '@ury/core';
import { showToast } from '@ury/ui';
import Payment from './Payment';
import { TillContext } from '../components/till-context';
import recorded from '../test/payment-bodies.json';
import { printOrder } from '../lib/print';
import { checkBillBeforePayment } from '../lib/payment-api';
import { forgetMembers } from '../lib/member-check';
import { searchCustomers } from '../lib/customer-api';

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
  cashModes: ['Cash'],
  user: null as null | { name: string; roles: string[] },
  selectedOrder: null as any,
}));

vi.mock('../store/pos-store', () => {
  const fetchPaymentModes = () => {};
  return { usePOSStore: () => ({ paymentModes: env.modes, cashModes: env.cashModes, fetchPaymentModes, posProfile: env.profile, currency: 'AED' }) };
});
vi.mock('../store/root-store', () => {
  const useRootStore = (select: (s: any) => unknown) => select({ user: env.user });
  useRootStore.getState = () => ({ selectedOrder: env.selectedOrder, clearSelectedOrder: () => { env.selectedOrder = null; } });
  useRootStore.setState = (next: any) => Object.assign(env, next);
  return { useRootStore };
});
vi.mock('../lib/print', () => ({ printOrder: vi.fn() }));
// Asked as the page opens and takes no money: kept apart from the posts the tests make fail or hang.
vi.mock('../lib/payment-api', async (original) => ({
  ...(await original<object>()),
  checkBillBeforePayment: vi.fn(async () => []),
}));
vi.mock('../lib/customer-api', () => ({
  searchCustomers: vi.fn(async () => [{ name: 'CUST-1', content: 'Customer Name : Sara | Mobile Number : 0550000000' }]),
  addCustomer: vi.fn(),
}));
const panel = vi.hoisted(() => ({ mount: vi.fn() }));
vi.mock('/assets/demo/panel.js', () => panel);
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
  // A queued one-time answer must not outlive a test that failed before using it.
  vi.mocked(searchCustomers).mockReset();
  forgetMembers();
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
  env.cashModes = ['Cash'];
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

const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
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
  page: () => Promise<void>;
  payments: Array<{ mode_of_payment: string; amount: number }>;
}
const applyInPage = async (kind: 'Percentage' | 'Amount', value: string) => {
  fireEvent.click(await ready('Add: Discount'));
  const sheet = within(screen.getByRole('dialog'));
  fireEvent.click(sheet.getByRole('radio', { name: kind }));
  type(sheet.getByRole('spinbutton'), value);
  fireEvent.click(sheet.getByRole('button', { name: 'Apply' }));
};

const CASES: Case[] = [
  { name: 'cash, exact', page: async () => {}, payments: [{ mode_of_payment: 'Cash', amount: 125 }] },
  {
    name: 'cash with change',
    page: async () => { fireEvent.click(await ready('200')); },
    payments: [{ mode_of_payment: 'Cash', amount: 200 }],
  },
  {
    name: 'card in full',
    page: async () => { fireEvent.click(screen.getByRole('radio', { name: 'Credit Card' })); },
    payments: [{ mode_of_payment: 'Credit Card', amount: 125 }],
  },
  {
    name: 'split',
    page: async () => {
      fireEvent.click(await ready('Split payment'));
      type(screen.getByLabelText('Credit Card'), '100');
      fireEvent.click(button('Rest here: Cash'));
    },
    payments: [{ mode_of_payment: 'Cash', amount: 25 }, { mode_of_payment: 'Credit Card', amount: 100 }],
  },
  {
    name: 'percentage discount',
    page: async () => { await applyInPage('Percentage', '10'); await ready(/^Pay .*112.5/); },
    payments: [{ mode_of_payment: 'Cash', amount: 112.5 }],
  },
  {
    name: 'amount discount',
    page: async () => { await applyInPage('Amount', '15'); await ready(/^Pay .*110/); },
    payments: [{ mode_of_payment: 'Cash', amount: 110 }],
  },
  {
    name: 'a discount already on the bill',
    setup: () => { server.bill.discount_amount = 25; },
    page: async () => {},
    payments: [{ mode_of_payment: 'Cash', amount: 100 }],
  },
  {
    name: 'points',
    setup: withLoyalty,
    page: async () => { await redeemPoints(); await ready(/^Pay .*105/); },
    payments: [{ mode_of_payment: 'Cash', amount: 105 }],
  },
  {
    name: 'a table bill',
    setup: () => { server.bill.restaurant_table = 'T2'; server.bill.order_type = 'Dine In'; },
    page: async () => {},
    payments: [{ mode_of_payment: 'Cash', amount: 125 }],
  },
];

/* The requests the old payment dialog sent for these cases, except that a discount the cashier did not change is no longer sent. */
describe('sends the recorded requests', () => {
  it.each(CASES.flatMap((c) => [true, false].map((print) => ({ ...c, print, title: `${c.name}, ${print ? 'printing' : 'not printing'}` }))))(
    '$title',
    async ({ title, setup, page, payments, print }) => {
      setup?.();
      await openPage();
      await ready(/^Pay /);
      await page();
      if (!print) noPrint();
      await press(/^Pay /);
      await screen.findByRole('button', { name: 'New order' });
      expect(makeInvoice()[0].payments).toEqual(payments);
      expect(server.posts).toEqual((recorded as Record<string, unknown>)[title]);
    }
  );
});

describe('cash goes by the type of the method, not by its name (UB-235)', () => {
  it.each(['Cash AED', 'نقدا'])('%s takes more than the bill and gives change', async (name) => {
    env.modes = ['Credit Card', name];
    env.cashModes = [name];
    await openPage();
    await ready(/^Pay /);
    expect(screen.getByRole('radio', { name })).toBeChecked();
    type(screen.getByLabelText('Cash received'), '200');
    expect(screen.getByTestId('payment-change')).toHaveTextContent('75');
    noPrint();
    await press(/^Pay /);
    expect(await screen.findByTestId('payment-change-due')).toHaveTextContent('75');
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: name, amount: 200 }]);
  });

  it('a method only named Cash, of another type, takes the exact amount', async () => {
    env.cashModes = [];
    await openPage();
    await ready(/^Pay /);
    expect(screen.queryByLabelText('Cash received')).toBeNull();
    fireEvent.click(await ready('Split payment'));
    type(screen.getByLabelText('Cash'), '200');
    expect(button(/^Pay /)).toBeDisabled();
  });
});

describe('a part of the bill (UB-236)', () => {
  const pay60 = async () => {
    await openPage();
    await ready(/^Pay /);
    type(screen.getByLabelText('Cash received'), '60');
  };

  it('is refused unless the POS Profile allows it', async () => {
    await pay60();
    expect(button(/^Pay /)).toBeDisabled();
    expect(screen.queryByTestId('payment-part')).toBeNull();
    expect(screen.getByText(/65 still to pay/)).toBeInTheDocument();
  });

  it('is taken when the POS Profile allows it, and says what stays open before and after', async () => {
    env.profile.allow_partial_payment = 1;
    await pay60();
    expect(screen.getByTestId('payment-part')).toHaveTextContent(/65.* stays open/);
    noPrint();
    await press(/^Take part payment .*60/);
    expect(await screen.findByRole('heading', { name: /^Paid .*60/ })).toBeInTheDocument();
    expect(screen.getByTestId('payment-left-open')).toHaveTextContent(/65.* stays open/);
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: 'Cash', amount: 60 }]);
  });

  it('still needs an amount, and all of a bill that was partly paid online', async () => {
    env.profile.allow_partial_payment = 1;
    const view = await openPage();
    await ready(/^Pay /);
    type(screen.getByLabelText('Cash received'), '');
    expect(button(/^Pay /)).toBeDisabled();
    view.unmount();
    server.paid_online = 50;
    await openPage();
    await ready(/^Pay .*75/);
    type(screen.getByLabelText('Cash received'), '60');
    expect(button(/^Pay /)).toBeDisabled();
  });
});

describe('no part payment for the unnamed customer (R22-3)', () => {
  /**
   * The loyalty sheet ignores Close while its panel is busy, and hears that the panel is idle one effect after
   * the panel shows it. A tap cannot come in between; a test can, so let the effect run first.
   */
  const closeSheet = async () => {
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  const chooseSara = async () => {
    fireEvent.click(screen.getByTestId('payment-customer'));
    type(screen.getByPlaceholderText(/search/i), 'Sara');
    fireEvent.mouseDown(await screen.findByText('Sara'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  const allowPart = () => {
    env.profile.allow_partial_payment = 1;
    env.profile.default_customer = { customer: 'Walk-in' };
  };

  it('holds Pay until a customer is chosen, then bills them and shows their name', async () => {
    allowPart();
    await openPage();
    noPrint();
    type(await screen.findByLabelText('Cash received'), '60');
    expect(screen.getByTestId('payment-part')).toHaveTextContent(/needs a named customer.*65.* would stay open/);
    expect(screen.getByTestId('payment-part').textContent).toMatch(/\S\u00a065/); // never broken over two lines
    expect(button(/^Pay /)).toBeDisabled();
    expect(screen.getByTestId('payment-customer')).toHaveClass('border-primary', 'text-primary'); // the next step
    await chooseSara();
    expect(screen.getByTestId('payment-part')).toHaveTextContent(/65.* stays open.*Sara.* owes it/);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sara');
    await press(/^Take part payment/);
    await settle();
    expect(makeInvoice()[0]).toMatchObject({ customer: 'CUST-1', payments: [{ mode_of_payment: 'Cash', amount: 60 }] });
  });

  it('counts the customer of an order type as unnamed too, and not a full payment', async () => {
    allowPart();
    env.profile.order_type_customer_map = { 'Take Away': { customer: 'Guest' } };
    server.bill.customer = 'Guest';
    await openPage();
    expect(screen.queryByTestId('payment-part')).toBeNull();
    await ready(/^Pay /);
    type(screen.getByLabelText('Cash received'), '60');
    expect(screen.getByTestId('payment-customer')).toBeEnabled();
    expect(button(/^Pay /)).toBeDisabled();
  });

  it('names a member found or added for the bill as the one who owes the rest', async () => {
    withLoyalty();
    allowPart();
    server.bill.mobile_number = '0500000000';
    server.bill.customer = 'OTHER';
    server.bill.customer_name = 'Omar';
    env.profile.order_type_customer_map = { 'Take Away': { customer: 'OTHER' } };
    await openPage();
    type(await screen.findByLabelText('Cash received'), '60');
    fireEvent.click(await screen.findByTestId('loyalty-add'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Asha');
    expect(screen.getByTestId('payment-part')).toHaveTextContent(/65.* stays open.*Asha.* owes it/);
    expect(screen.getByTestId('payment-customer')).toHaveTextContent('Change');
  });

  it('names a member found in the sheet, also after it is closed', async () => {
    withLoyalty();
    allowPart();
    await openPage();
    type(await screen.findByLabelText('Cash received'), '60');
    fireEvent.click(await screen.findByTestId('loyalty-open'));
    type(screen.getByLabelText(/phone/i), '501234567');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    await screen.findByTestId('loyalty-use-points');
    await closeSheet();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Asha');
    expect(screen.getByTestId('payment-part')).toHaveTextContent(/Asha.* owes it/);
  });

  it('drops the member of the customer chosen before, and checks the new one', async () => {
    const card = (state: string) =>
      waitFor(() => {
        expect(screen.getByTestId('loyalty-card')).toHaveAttribute('data-state', state);
        return screen.getByTestId('loyalty-card');
      });
    withLoyalty();
    allowPart();
    const rows = (name: string, id: string, phone: string) => [
      { name: id, content: `Customer Name : ${name} | Mobile Number : ${phone}` },
    ];
    vi.mocked(searchCustomers)
      .mockResolvedValueOnce(rows('Asha', 'MEMBER', '0551111111'))
      .mockResolvedValueOnce(rows('Omar', 'CUST-2', '0552222222'));
    const usual = vi.mocked(call.post).getMockImplementation()!;
    vi.mocked(call.post).mockImplementation((async (method: string, body: any) =>
      last(method) === 'lookup' && body.phone === '0552222222' ? { message: { found: false } } : usual(method, body)) as any);
    const choose = async (name: string) => {
      fireEvent.click(screen.getByTestId('payment-customer'));
      const change = within(screen.getByRole('dialog')).queryByRole('button', { name: 'Change' });
      if (change) fireEvent.click(change);
      type(screen.getByPlaceholderText(/search/i), name);
      fireEvent.mouseDown(await screen.findByText(name, { selector: 'div' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    await openPage();
    type(await screen.findByLabelText('Cash received'), '60');
    await choose('Asha');
    await card('member');
    fireEvent.click(screen.getByTestId('loyalty-open'));
    await screen.findByTestId('loyalty-balance');
    await closeSheet();
    await choose('Omar');
    expect(await card('not_member')).not.toHaveTextContent('Asha');
    noPrint();
    await press(/^Take part payment/);
    await settle();
    expect(makeInvoice()[0].customer).toBe('CUST-2');
  });

  it('keeps the customer while their points are a discount on the bill', async () => {
    withLoyalty();
    allowPart();
    (window as any).frappe.boot.ury_pos_loyalty.capabilities.redeem_mode = 'discount';
    const usual = vi.mocked(call.post).getMockImplementation()!;
    vi.mocked(call.post).mockImplementation((async (method: string, body: any) => {
      if (last(method) !== 'apply') return usual(method, body);
      server.bill.discount_amount = 20;
      return { message: { ok: true, points: 200, amount: 20, redeem_mode: 'discount', hold_id: null } };
    }) as any);
    await openPage();
    await redeemPoints();
    await waitFor(() => expect(screen.getByTestId('payment-due')).toHaveTextContent('105'));
    type(screen.getByLabelText('Cash received'), '60');
    expect(screen.getByTestId('payment-part')).toHaveTextContent(/Asha.* owes it/);
    expect(screen.queryByTestId('payment-customer')).toBeNull();
  });

  it('checks the chosen customer for membership, and Cancel loyalty goes back to them', async () => {
    withLoyalty();
    allowPart();
    await openPage();
    type(await screen.findByLabelText('Cash received'), '60');
    await chooseSara();
    await waitFor(() =>
      expect(vi.mocked(call.post)).toHaveBeenCalledWith('ury.loyalty.api.lookup', { phone: '0550000000' })
    );
    // The number leads to the record MEMBER, not to the one chosen.
    fireEvent.click(await screen.findByTestId('loyalty-add'));
    fireEvent.click(await screen.findByTestId('loyalty-open'));
    await screen.findByTestId('loyalty-balance');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel loyalty' }));
    noPrint();
    await press(/^Take part payment/);
    await settle();
    expect(makeInvoice()[0].customer).toBe('CUST-1');
  });
});

describe('discounts', () => {
  it('offers none on a profile without discounts', async () => {
    env.profile.enable_discount = 0;
    await openPage();
    await ready(/^Pay /);
    expect(screen.queryByTestId('payment-discount-row')).toBeNull();
  });

  it('asks the server about the bill before showing a total, and tells the cashier what changed', async () => {
    vi.mocked(checkBillBeforePayment).mockImplementationOnce(async () => {
      server.bill.discount_amount = 0; // the offer on the draft came off just now
      return ['The discount came off. New total 125.'];
    });
    server.bill.discount_amount = 8;
    await openPage();
    await ready(/^Pay .*125/);
    expect(screen.getByText(/The discount came off/)).toBeInTheDocument();
    expect(vi.mocked(checkBillBeforePayment)).toHaveBeenCalledWith('INV-1');
  });

  it('does not take payment until the server has looked at the bill', async () => {
    let answer: (notices: string[]) => void = () => {};
    vi.mocked(checkBillBeforePayment).mockImplementationOnce(() => new Promise<string[]>((resolve) => (answer = resolve)));
    await openPage();
    await waitFor(() => expect(screen.getByTestId('payment-due')).toHaveTextContent('125'));
    expect(button(/^Pay /)).toBeDisabled();
    answer([]);
    await ready(/^Pay .*125/);
  });

  it('refuses an amount above the bill', async () => {
    env.profile.max_discount_percentage = 0;
    await openPage();
    await applyInPage('Amount', '500');
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeInTheDocument();
    expect(sequence()).toEqual([]);
  });

  it('holds Pay until the total of a new discount has loaded', async () => {
    await openPage();
    await ready(/^Pay /);
    const usual = vi.mocked(call.get).getMockImplementation()!;
    let answer = () => {};
    vi.mocked(call.get).mockImplementation((async (method: string, args: any) => {
      if (last(method) === 'get_payment_totals') await new Promise<void>((resolve) => (answer = resolve));
      return usual(method, args);
    }) as any);
    await applyInPage('Percentage', '10');
    expect(screen.queryByRole('button', { name: /^Pay .*125/ })?.hasAttribute('disabled') ?? true).toBe(true);
    await waitFor(() => expect(vi.mocked(call.get).mock.calls.some(([, a]: any) => a?.additionalDiscount === 10)).toBe(true));
    answer();
    await ready(/^Pay .*112.5/);
  });

  it('goes back to the full bill when the server refuses the discount', async () => {
    await openPage();
    await ready(/^Pay /);
    const usual = vi.mocked(call.get).getMockImplementation()!;
    vi.mocked(call.get).mockImplementation((async (method: string, args: any) => {
      if (args?.additionalDiscount) throw new Error('Discount not allowed');
      return usual(method, args);
    }) as any);
    await applyInPage('Percentage', '10');
    expect(await screen.findByText('Discount not allowed')).toBeInTheDocument();
    noPrint();
    await press(/^Pay .*125/);
    await settle();
    expect(makeInvoice()[0]).toMatchObject({ additionalDiscount: null, payments: [{ mode_of_payment: 'Cash', amount: 125 }] });
  });
});

describe('loyalty on a server with codes and discounts', () => {
  const useOlderServer = () => {
    (window as any).frappe = { boot: { ury_pos_loyalty: { method_root: 'urysquare.api.v1.pos_loyalty' } } };
    const usual = vi.mocked(call.post).getMockImplementation()!;
    const replies: Record<string, unknown> = {
      lookup: { found: true, customer: 'MEMBER', member_id: 'M1', name: 'Asha', tier: 'Gold', has_points: true },
      send_code: { sent: true, channel: 'SMS', expires_in: 300 },
      verify_code: { ok: true, redeem_token: 'tok', balance: 400, point_value: 0.25, min_points: 0, max_points: 400 },
      apply_points: { ok: true, discount_amount: 50, hold_id: 'H-9' },
    };
    vi.mocked(call.post).mockImplementation((async (method: string, body: any) => {
      if (!method.startsWith('urysquare.')) return usual(method, body);
      if (last(method) === 'apply_points') server.bill.discount_amount = 50;
      return { message: replies[last(method)!] };
    }) as any);
  };
  const findMember = async () => {
    fireEvent.click(await screen.findByTestId('loyalty-open'));
    type(screen.getByLabelText(/phone/i), '501234567');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  };

  it('sends the member, the hold and no cashier discount', async () => {
    useOlderServer();
    await openPage();
    await findMember();
    fireEvent.click(await screen.findByTestId('loyalty-send-code'));
    fireEvent.paste(await screen.findByTestId('loyalty-code-0'), { clipboardData: { getData: () => '123456' } });
    type(await screen.findByTestId('loyalty-points'), '200');
    fireEvent.click(screen.getByTestId('loyalty-apply'));
    await ready(/^Pay .*75/);
    noPrint();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0]).toMatchObject({
      customer: 'MEMBER',
      additionalDiscount: null,
      extension_payload: { pos_loyalty: { hold_id: 'H-9', points: 200, member_id: 'M1' } },
    });
  });

  it('holds Pay while loyalty is half done, and Cancel gives it back', async () => {
    useOlderServer();
    await openPage();
    await findMember();
    await screen.findByTestId('loyalty-member');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Pay /, hidden: true })?.hasAttribute('disabled')).toBe(true));
    fireEvent.click(screen.getByTestId('loyalty-cancel'));
    noPrint();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0].customer).toBe('Walk-in');
  });

  it.each([undefined, { boot: { ury_pos_loyalty: { lookup_only: true } } }])('offers no loyalty with %o', async (frappe) => {
    (window as any).frappe = frappe;
    await openPage();
    await ready(/^Pay /);
    expect(screen.queryByTestId('loyalty-open')).toBeNull();
  });
});

/**
 * R18-4 to R18-6: 60.00 of dishes and a coupon, with the discount rules of the server (_prepare_invoice_for_payment)
 * and an app that puts the coupon back on the bill when a payment is made.
 */
describe('a coupon on the bill', () => {
  interface Till { allowed: boolean; base: 'Grand Total' | 'Net Total'; tax: 'none' | 'on top' | 'included' }
  /** The bill with `discount` taken off `base`. */
  const totalOf = (tax: Till['tax'], discount: number, base: Till['base']) => {
    const factor = tax === 'none' ? 1 : 1.05;
    const net = tax === 'included' ? 60 / factor : 60;
    const total = base === 'Net Total' ? (net - discount) * factor : net * factor - discount;
    return Math.round(total * 100) / 100;
  };
  const refusal = (message: string) => ({ httpStatus: 417, exc_type: 'ValidationError', _server_messages: JSON.stringify([JSON.stringify({ message })]) });

  const coupon = { saved: 0, percentage: 0, app: 0, base: 'Grand Total' as Till['base'] };
  let closedAt: number | null;
  /** Runs when a payment arrives, before it is answered. */
  let answer: (due: number) => void;

  const useTill = (till: Till, { saved = 5, percentage = 0, app = saved, base = 'Grand Total' }: Partial<typeof coupon> = {}) => {
    env.profile.enable_discount = till.allowed ? 1 : 0;
    Object.assign(coupon, { saved, percentage, app, base });
    closedAt = null;
    answer = () => {};
    const bill = () => Object.assign(server.bill, { discount_amount: coupon.saved, additional_discount_percentage: coupon.percentage });
    bill();
    const asked = (args: any) => {
      if (args.additionalDiscount) {
        if (!till.allowed) throw refusal('Discounts are not enabled for POS Profile Main.');
        const gross = totalOf(till.tax, 0, till.base);
        return args.discountType === 'amount'
          ? { discount: args.additionalDiscount, base: till.base }
          : { discount: (gross * args.additionalDiscount) / 100, base: 'Grand Total' as const };
      }
      return { discount: 'discountType' in args ? 0 : coupon.saved, base: coupon.base };
    };
    const read = vi.mocked(call.get).getMockImplementation()!;
    vi.mocked(call.get).mockImplementation((async (method: string, args: any) => {
      if (last(method) !== 'get_payment_totals') return read(method, args);
      const { discount, base: on } = asked(args);
      const payable = totalOf(till.tax, discount, on);
      return { message: { subtotal: payable + discount, discount, bill_total: payable, payable, paid_online: 0 } };
    }) as any);
    const post = vi.mocked(call.post).getMockImplementation()!;
    vi.mocked(call.post).mockImplementation((async (method: string, body: any) => {
      if (last(method) !== 'make_invoice') return post(method, body);
      await post(method, body);
      const { discount } = asked(body);
      const due = totalOf(till.tax, coupon.app, coupon.base);
      const paid = body.payments.reduce((sum: number, row: any) => sum + row.amount, 0);
      const card = body.payments.some((row: any) => row.mode_of_payment !== 'Cash');
      answer(due);
      if ((card && paid > due) || paid < due || (coupon.app !== discount && coupon.app !== coupon.saved)) {
        coupon.saved = coupon.app; // the draft keeps what the app asked for
        bill();
        throw refusal(`${due.toFixed(2)} is due.`);
      }
      closedAt = due;
      return { message: {} };
    }) as any);
  };
  const byCard = async () => {
    await ready(/^Pay /);
    fireEvent.click(screen.getByRole('radio', { name: 'Credit Card' }));
    noPrint();
  };
  const due = () => screen.getByTestId('payment-due').textContent;
  const NONE: Till = { allowed: true, base: 'Grand Total', tax: 'none' };

  it.each<[string, Till, number]>([
    ['the profile allows no discounts', { allowed: false, base: 'Grand Total', tax: 'none' }, 55],
    ['tax on top, discounts on Grand Total', { allowed: true, base: 'Grand Total', tax: 'on top' }, 57.75],
    ['tax included, discounts on Net Total', { allowed: true, base: 'Net Total', tax: 'included' }, 55],
    ['no tax', NONE, 55],
    ['tax included, discounts on Grand Total', { allowed: true, base: 'Grand Total', tax: 'included' }, 55],
    ['tax on top, discounts on Net Total', { allowed: true, base: 'Net Total', tax: 'on top' }, 57.75],
  ])('asks for what the bill is, and takes a card at once: %s', async (_name, till, total) => {
    // The coupon is worked out on the dishes: with tax on top it also takes its tax off.
    useTill(till, { base: till.tax === 'on top' ? 'Net Total' : 'Grand Total' });
    await openPage();
    await byCard();
    expect(due()).toContain(String(total));
    await press(/^Pay /);
    await screen.findByRole('button', { name: 'New order' });
    expect(makeInvoice()).toHaveLength(1);
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: 'Credit Card', amount: total }]);
    expect(closedAt).toBe(total);
  });

  it.each([true, false])('keeps a percentage on the bill (profile allows discounts: %s)', async (allowed) => {
    useTill({ ...NONE, allowed }, { saved: 6, percentage: 10 });
    await openPage();
    await byCard();
    expect(due()).toContain('54');
    await press(/^Pay /);
    await screen.findByRole('button', { name: 'New order' });
    expect(makeInvoice()[0].payments).toEqual([{ mode_of_payment: 'Credit Card', amount: 54 }]);
    // As a percentage: an amount would refund too little when some of the dishes are returned.
    if (allowed) expect(makeInvoice()[0]).toMatchObject({ additionalDiscount: 10, discountType: 'percentage' });
    else expect(makeInvoice()[0]).toMatchObject({ additionalDiscount: null });
    expect('discountType' in makeInvoice()[0]).toBe(allowed);
  });

  it.each([
    ['a merged bill', () => { server.bill.custom_merged_pos_invoice = 'INV-2'; }],
    ['a role the server takes no discount from', () => {
      env.user = { name: 'x', roles: ['URY Captain'] };
      env.profile.role_allowed_for_billing = [{ role: 'URY Captain' }];
    }],
  ])('leaves the saved percentage to the server for %s', async (_why, setup) => {
    useTill(NONE, { saved: 6, percentage: 10 });
    setup();
    await openPage();
    await byCard();
    await press(/^Pay .*54/);
    await settle();
    expect(makeInvoice()[0]).toMatchObject({ additionalDiscount: null });
    expect(makeInvoice()[0]).not.toHaveProperty('discountType');
  });

  it('sends the percentage that is on the bill now, not the one it had when the page opened', async () => {
    useTill(NONE, { saved: 6, percentage: 10 });
    await openPage();
    await byCard();
    await ready(/^Pay .*54/);
    Object.assign(coupon, { saved: 12, app: 12, percentage: 20 });
    Object.assign(server.bill, { discount_amount: 12, additional_discount_percentage: 20 });
    await press(/^Pay .*54/);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The total is now .*48\.$/));
    await afterChange();
    await press(/^Pay .*48/);
    await settle();
    expect(makeInvoice()[0]).toMatchObject({ additionalDiscount: 20, discountType: 'percentage' });
  });

  it('says that a discount typed here was removed by a refusal', async () => {
    useTill(NONE, { saved: 0, app: 5 });
    await openPage();
    noPrint();
    await applyInPage('Amount', '2');
    await press(/^Pay .*58/);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/55.00 is due\. The discount you entered was removed\. The total is now .*55\.$/)
    );
  });

  it('can still take the saved discount off, or change it', async () => {
    useTill(NONE);
    await openPage();
    await ready(/^Pay .*55/);
    fireEvent.click(button('Remove: Discount'));
    await ready(/^Pay .*60/);
    expect(vi.mocked(call.get).mock.lastCall![1]).toMatchObject({ additionalDiscount: null, discountType: 'percentage' });
    await applyInPage('Amount', '8');
    await ready(/^Pay .*52/);
  });

  it('after a refusal clears the cash that was typed, says the new total and records no wrong change', async () => {
    useTill(NONE, { saved: 0, app: 5 });
    await openPage();
    noPrint();
    await ready(/^Pay .*60/);
    type(screen.getByLabelText('Cash received'), '60');
    await press(/^Pay .*60/);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/55.00 is due\. The total is now .*55\.$/));
    expect(due()).toContain('55');
    expect(screen.getByLabelText('Cash received')).toHaveValue(55);
    expect(screen.getByTestId('payment-discount-row')).toHaveTextContent('5');
    // A second tap where Pay was does not pay the new amount.
    fireEvent.click(await ready(/^Pay .*55/));
    expect(makeInvoice()).toHaveLength(1);
    await afterChange();
    await press(/^Pay .*55/);
    await screen.findByRole('button', { name: 'New order' });
    expect(makeInvoice()[1].payments).toEqual([{ mode_of_payment: 'Cash', amount: 55 }]);
    expect(screen.queryByTestId('payment-change-due')).toBeNull();
  });

  it('clears the amounts of a split after a refusal', async () => {
    useTill(NONE, { saved: 0, app: 5 });
    await openPage();
    noPrint();
    fireEvent.click(await ready('Split payment'));
    type(screen.getByLabelText('Credit Card'), '40');
    fireEvent.click(button('Rest here: Cash'));
    await press(/^Pay /);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/The total is now .*55\.$/));
    expect(screen.getByLabelText('Credit Card')).toHaveValue(null);
    expect(screen.getByLabelText('Cash')).toHaveValue(null);
    expect(button(/^Pay /)).toBeDisabled();
  });

  it('drops a discount the cashier typed when a refusal means that an app changed it', async () => {
    useTill(NONE, { saved: 5, app: 5 });
    await openPage();
    noPrint();
    await ready(/^Pay .*55/);
    fireEvent.click(button('Remove: Discount'));
    await ready(/^Pay .*60/);
    fireEvent.click(screen.getByRole('radio', { name: 'Credit Card' }));
    await press(/^Pay .*60/); // the app puts the coupon back, so 60 on the card is too much
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/The total is now .*55\.$/));
    expect(screen.getByRole('alert')).not.toHaveTextContent('removed'); // it was taken off here, not entered
    await afterChange();
    await press(/^Pay .*55/);
    await screen.findByRole('button', { name: 'New order' });
    expect(closedAt).toBe(55);
  });

  it('says the new total when the refusal itself was lost', async () => {
    useTill(NONE, { saved: 0, app: 5 });
    const post = vi.mocked(call.post).getMockImplementation()!;
    vi.mocked(call.post).mockImplementation((async (method: string, body: any) => {
      try {
        return await post(method, body);
      } catch {
        throw { httpStatus: 0, message: 'Network Error' };
      }
    }) as any);
    await openPage();
    await byCard();
    await press(/^Pay .*60/);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^No answer from the server\..* The total is now .*55\.$/));
    await afterChange();
    await press(/^Pay .*55/);
    await screen.findByRole('button', { name: 'New order' });
    expect(closedAt).toBe(55);
  });

  it.each([true, false])('a second till with an old total is told before it pays (own discount typed: %s)', async (typed) => {
    useTill(NONE, { saved: 0, app: 5 });
    await openPage();
    noPrint();
    await ready(/^Pay .*60/);
    if (typed) await applyInPage('Amount', '2');
    await ready(typed ? /^Pay .*58/ : /^Pay .*60/);
    type(screen.getByLabelText('Cash received'), '100');
    // The other till was refused: the bill has the coupon now, and the server will not refuse again.
    coupon.saved = 5;
    Object.assign(server.bill, { discount_amount: 5 });
    await press(/^Pay /);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        typed ? /^The discount you entered was removed\. The total is now .*55\.$/ : /^The total is now .*55\.$/
      )
    );
    expect(makeInvoice()).toHaveLength(0);
    expect(screen.getByLabelText('Cash received')).toHaveValue(55);
    await afterChange();
    await press(/^Pay .*55/);
    await settle();
    expect(closedAt).toBe(55);
  });

  it('keeps Pay disabled while the total is read again after a refusal', async () => {
    useTill(NONE, { saved: 0, app: 5 });
    await openPage();
    await byCard();
    const read = vi.mocked(call.get).getMockImplementation()!;
    let go = () => {};
    answer = () => {
      vi.mocked(call.get).mockImplementation((async (method: string, args: any) => {
        if (last(method) === 'get_payment_totals') await new Promise<void>((resolve) => (go = resolve));
        return read(method, args);
      }) as any);
    };
    await press(/^Pay .*60/);
    await screen.findByRole('alert');
    await waitFor(() => expect(button(/^Pay/)).toBeDisabled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(button(/^Pay/)).toBeDisabled();
    go();
    await ready(/^Pay .*55/);
  });
});

describe('payment panels of other apps', () => {
  it('mounts a registered panel and applies what it reports', async () => {
    (window as any).frappe = { boot: { ury_payment_panels: [{ name: 'demo', script: '/assets/demo/panel.js' }] } };
    let ctx: any;
    const unmount = vi.fn();
    panel.mount.mockImplementation((_el: HTMLElement, c: any) => {
      ctx = c;
      return { unmount };
    });
    const view = await openPage();
    await waitFor(() => expect(panel.mount).toHaveBeenCalledTimes(1));
    expect(ctx).toMatchObject({ invoice: 'INV-1', customer: 'Walk-in' });

    server.bill.discount_amount = 50;
    act(() => {
      ctx.setDiscount({ amount: 50, roundedTotal: 75 });
      ctx.setCustomer('MEMBER-CUSTOMER');
      ctx.setPayload({ ref: 'H1' });
    });
    await ready(/^Pay .*75/);
    noPrint();
    await press(/^Pay /);
    await settle();
    const args = makeInvoice()[0];
    expect(args).toMatchObject({ customer: 'MEMBER-CUSTOMER', additionalDiscount: null, extension_payload: { demo: { ref: 'H1' } } });
    expect('discountType' in args).toBe(false); // the draft keeps the discount the panel's app put on it
    expect(args.payments).toEqual([{ mode_of_payment: 'Cash', amount: 75 }]);
    view.unmount();
    expect(unmount).toHaveBeenCalled();
  });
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
    expect(screen.getByTestId('payment-remaining')).toHaveTextContent(/Still to pay.*25$/);
    expect(screen.queryByTestId('payment-change')).toBeNull();
    expect(button(/^Pay .*125/)).toBeDisabled();
    expect(screen.getByText(/25 still to pay/)).toBeInTheDocument();
    fireEvent.click(button(/^Pay /));
    expect(server.posts).toEqual([]);
  });

  it('in a split, only cash can be more than what is due', async () => {
    await openPage();
    noPrint();
    fireEvent.click(await ready('Split payment'));
    type(screen.getByLabelText('Credit Card'), '175');
    expect(button(/^Pay /)).toBeDisabled();
    expect(screen.queryByTestId('payment-change')).toBeNull();
    expect(screen.getByText(/too much\. Only cash can be more than the amount due\.$/)).toBeInTheDocument();
    type(screen.getByLabelText('Cash'), '10'); // cash does not excuse the card
    expect(button(/^Pay /)).toBeDisabled();

    type(screen.getByLabelText('Credit Card'), '100');
    type(screen.getByLabelText('Cash'), '50');
    expect(screen.getByTestId('payment-change')).toHaveTextContent('25');
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0].payments).toEqual([
      { mode_of_payment: 'Cash', amount: 50 },
      { mode_of_payment: 'Credit Card', amount: 100 },
    ]);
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

  it('a double tap on Save and pay in the register does not pay', async () => {
    await openPage({ from: '/register', notSentToKitchen: ['Tea'] }); // what OrderPanel sends
    expect(screen.getByText(/Tea/)).toBeInTheDocument();
    noPrint();
    fireEvent.click(await ready(/^Pay /)); // Pay is where Save and pay was
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.posts).toEqual([]);
    await afterChange();
    fireEvent.click(button(/^Pay /));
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

describe('a printed bill whose total has changed', () => {
  const notice = () => screen.queryByTestId('print-again');

  it('asks for a new print after points were used, without holding up Pay', async () => {
    withLoyalty();
    await openPage();
    await ready(/^Pay .*125/);
    expect(notice()).toBeNull();
    await redeemPoints();
    await ready(/^Pay .*105/);
    expect(notice()).toHaveTextContent('Total changed, print again.');
    fireEvent.click(within(notice()!).getByRole('button', { name: 'Print again' }));
    await waitFor(() => expect(sequence()).toEqual(['print']));
    await waitFor(() => expect(notice()).toBeNull());
  });

  it('prints a discount with the payment, because only the payment saves it', async () => {
    env.profile.enable_payment_without_printing = 0; // no print box on this profile
    await openPage();
    await ready(/^Pay .*125/);
    await applyInPage('Percentage', '10');
    await ready(/^Pay .*112.5/);
    fireEvent.click(within(notice()!).getByRole('button', { name: 'Print when paying' }));
    expect(notice()).toHaveTextContent('Total changed. The new bill prints when you pay.');
    expect(within(notice()!).queryByRole('button')).toBeNull();
    await press(/^Pay .*112.5/);
    await waitFor(() => expect(sequence()).toEqual(['make_invoice', 'print', 'submit_order_invoice']));
  });

  it('is quiet when the discount is taken off again, or the bill was never printed', async () => {
    const view = await openPage();
    await ready(/^Pay .*125/);
    await applyInPage('Percentage', '10');
    await ready(/^Pay .*112.5/);
    expect(notice()).not.toBeNull();
    fireEvent.click(button('Remove: Discount'));
    await ready(/^Pay .*125/);
    expect(notice()).toBeNull();
    view.unmount();

    server.bill.invoice_printed = 0;
    await openPage();
    await ready(/^Pay .*125/);
    await applyInPage('Percentage', '10');
    await ready(/^Pay .*112.5/);
    expect(notice()).toBeNull();
  });
});

describe('loyalty block', () => {
  const asked = (name: string) => vi.mocked(call.post).mock.calls.filter(([m]) => last(m as string) === name);
  const answer = (replies: Record<string, unknown>) => {
    withLoyalty();
    const usual = vi.mocked(call.post).getMockImplementation()!;
    vi.mocked(call.post).mockImplementation((async (method: string, body: any) =>
      last(method)! in replies ? replies[last(method)!] : usual(method, body)) as any);
  };
  const card = (state: string) =>
    waitFor(() => {
      expect(screen.getByTestId('loyalty-card')).toHaveAttribute('data-state', state);
      return screen.getByTestId('loyalty-card');
    });

  it('says by itself that the guest is a member, with one request and no balance', async () => {
    withLoyalty();
    Object.assign(server.bill, { mobile_number: '0500000000', customer: 'MEMBER' });
    await openPage();
    const block = await card('member');
    expect(block).toHaveTextContent('Asha');
    expect(block).toHaveTextContent('On this bill, has points to use');
    expect(block).not.toHaveTextContent('500');
    await ready(/^Pay /);
    expect(asked('lookup')).toHaveLength(1);
    expect(asked('quote')).toHaveLength(0);
    noPrint();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0].customer).toBe('MEMBER');
  });

  it('says that a member found under another customer is not on the bill, and adds them only when asked (R22-2)', async () => {
    withLoyalty();
    Object.assign(server.bill, { mobile_number: '0500000000', customer: 'OTHER' });
    const view = await openPage();
    expect(await card('not_on_bill')).toHaveTextContent('Not on this bill yet');
    noPrint();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0].customer).toBe('OTHER'); // looking does not change the bill
    view.unmount();

    await openPage();
    await card('not_on_bill');
    fireEvent.click(screen.getByTestId('loyalty-add'));
    expect(await card('member')).toHaveTextContent('On this bill, has points to use');
    noPrint();
    await press(/^Pay /);
    await settle(2);
    expect(makeInvoice()[1].customer).toBe('MEMBER');
  });

  it('puts the first customer back when loyalty is cancelled after adding the member (R22-2)', async () => {
    withLoyalty();
    Object.assign(server.bill, { mobile_number: '0500000000', customer: 'OTHER' });
    await openPage();
    await card('not_on_bill');
    fireEvent.click(screen.getByTestId('loyalty-add'));
    await card('member');
    fireEvent.click(screen.getByTestId('loyalty-open'));
    await screen.findByTestId('loyalty-balance');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel loyalty' }));
    await card('not_on_bill');
    noPrint();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0].customer).toBe('OTHER');
  });

  it('goes from the block straight to the points when no code is needed', async () => {
    withLoyalty();
    Object.assign(server.bill, { mobile_number: '0500000000', customer: 'MEMBER' });
    await openPage();
    await card('member');
    fireEvent.click(screen.getByTestId('loyalty-open'));
    expect(await screen.findByTestId('loyalty-balance')).toHaveTextContent('500');
    expect(asked('quote')[0][1]).toMatchObject({ phone: '0500000000', customer: 'MEMBER' });
  });

  it.each([[null], ['12'], ['0000000000']])('asks nothing for the number %s', async (phone) => {
    withLoyalty();
    server.bill.mobile_number = phone;
    await openPage();
    await card('none');
    expect(asked('lookup')).toHaveLength(0);
  });

  it('asks nothing for the customer used when nobody is named', async () => {
    withLoyalty();
    server.bill.mobile_number = '0500000000';
    env.profile.default_customer = { customer: 'Walk-in' };
    await openPage();
    await card('none');
    expect(asked('lookup')).toHaveLength(0);
  });

  it('offers to join with the phone and the name of the bill', async () => {
    answer({ lookup: { message: { found: false } } });
    (window as any).frappe.boot.ury_pos_loyalty.capabilities = {
      ...(window as any).frappe.boot.ury_pos_loyalty.capabilities, enrol: true,
    };
    Object.assign(server.bill, { mobile_number: '0500000000', customer_name: 'Sample Guest' });
    await openPage();
    await card('not_member');
    fireEvent.click(screen.getByTestId('loyalty-join'));
    expect(await screen.findByDisplayValue('Sample Guest')).toBeInTheDocument();
  });

  it('never holds up Pay while it is checking', async () => {
    answer({ lookup: new Promise(() => {}) });
    server.bill.mobile_number = '0500000000';
    await openPage();
    await card('checking');
    noPrint();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()).toHaveLength(1);
  });

  it('says that a number several customers have needs a manager, and does not hold Pay', async () => {
    const shared = { message: { ok: false, error: { code: 'PHONE_SHARED', message: 'Several customers have this phone number.' } } };
    answer({ lookup: shared });
    server.bill.mobile_number = '0500000000';
    await openPage();
    const block = await card('shared');
    expect(block).toHaveTextContent('more than one customer. Ask a manager to check it.');
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
    await ready(/^Pay /);
    fireEvent.click(screen.getByTestId('loyalty-open'));
    type(screen.getByLabelText(/phone/i), '0500000000');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByTestId('loyalty-error')).toHaveTextContent('more than one customer');
  });

  it('does not check the bill of a delivery app (R22-10)', async () => {
    withLoyalty();
    Object.assign(server.bill, { order_type: 'Aggregators', customer: 'Delivery App', mobile_number: '0500000000' });
    await openPage();
    await ready(/^Pay /);
    expect(await card('none')).toHaveTextContent('Find member');
    expect(asked('lookup')).toHaveLength(0);
  });

  it('says so when loyalty does not answer, takes the payment and can try again', async () => {
    const down = Promise.reject(Object.assign(new Error('down'), { code: 'PROVIDER_DOWN' }));
    down.catch(() => {}); // handled when the till asks
    answer({ lookup: down });
    server.bill.mobile_number = '0500000000';
    await openPage();
    expect(await card('unavailable')).toHaveTextContent('Take the payment as usual.');
    expect(screen.getByTestId('loyalty-open')).toHaveTextContent('Find member'); // R22-9
    await ready(/^Pay /);
    withLoyalty();
    answer({ lookup: { message: { found: true, name: 'Asha', has_points: false } } });
    fireEvent.click(button(/^Try again/));
    await card('member');
  });
});

describe('loyalty sheet', () => {
  it('explains too few points and leads back to Pay', async () => {
    withLoyalty();
    const usual = vi.mocked(call.post).getMockImplementation()!;
    vi.mocked(call.post).mockImplementation((async (method: string, body: any) =>
      last(method) === 'quote'
        ? { message: { ok: true, balance: 20, point_value: 0.1, min_points: 100, max_points: 0, step: 1 } }
        : usual(method, body)) as any);
    await openPage();
    await ready(/^Pay /);
    fireEvent.click(screen.getByTestId('loyalty-open'));
    type(await screen.findByLabelText(/phone/i), '501234567');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    fireEvent.click(await screen.findByTestId('loyalty-use-points'));
    expect(await screen.findByTestId('loyalty-not-enough')).toHaveTextContent('Continue without points to go back to Pay.');
    expect(screen.queryByTestId('loyalty-apply')).toBeNull(); // nothing it could do
    fireEvent.click(screen.getByRole('button', { name: 'Continue without points' }));
    noPrint();
    await press(/^Pay /);
    await settle();
    expect(makeInvoice()[0].customer).toBe('MEMBER'); // the sale still earns
  });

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
      additionalDiscount: null, pos_profile: 'Main', table: null, submit_invoice: print ? 0 : 1,
    });
  });

  it('leaves the discount on the bill as it is when closing', async () => {
    server.subtotal = 200;
    server.bill.discount_amount = 16;
    server.paid_online = 184;
    await openPage();
    noPrint();
    await press('Close bill');
    await settle();
    expect(makeInvoice()[0]).toMatchObject({ additionalDiscount: null, payments: [] });
    expect(makeInvoice()[0]).not.toHaveProperty('discountType');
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
    expect(await screen.findByText(/^Refund .*24$/)).toBeInTheDocument();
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
    expect(screen.getByTestId('payment-due')).toHaveTextContent('Nothing to collect');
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
    expect(await screen.findByRole('heading', { name: 'Bill closed' })).toBeInTheDocument();
  });

  it('cannot close it without any payment method', async () => {
    server.points = 125;
    env.modes = [];
    await openPage();
    await screen.findByText('Nothing to collect');
    expect(button('Close bill')).toBeDisabled();
  });
});

describe('the bill adds up', () => {
  const figures = () =>
    Array.from(screen.getByTestId('payment-to-pay').parentElement!.children).map((row) => row.textContent!.replace(/\u00a0/g, ' '));

  it('says tax in the prices is included, after the total', async () => {
    await openPage();
    await ready(/^Pay /);
    expect(figures()).toEqual([expect.stringMatching(/^Total to pay.*125$/), expect.stringMatching(/^Includes VAT 5%.*5.95$/)]);
  });

  it('puts the included tax under the bill total, not under what is left to pay', async () => {
    server.paid_online = 100;
    await openPage();
    await ready(/^Pay /);
    expect(figures()).toEqual([
      expect.stringMatching(/^Bill total.*125$/),
      expect.stringMatching(/^Includes VAT 5%.*5.95$/),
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
    await ready(/^Pay /);
    await afterChange();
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

  const LOCKED = "(1205, 'Lock wait timeout exceeded; try restarting transaction')";
  it.each([
    ['saving', 'make_invoice', false, { httpStatus: 500, exc_type: 'QueryTimeoutError', exception: `frappe.exceptions.QueryTimeoutError: ${LOCKED}` }],
    ['settling', 'submit_order_invoice', true, { httpStatus: 417, exc_type: 'ValidationError', _server_messages: JSON.stringify([JSON.stringify({ message: `Error while settling order: ${LOCKED}` })]) }],
  ])('says the server is busy while %s, and a second try pays once', async (_step, failing, printing, error) => {
    const usual = vi.mocked(call.post).getMockImplementation()!;
    let busy = true;
    vi.mocked(call.post).mockImplementation((async (method: string, body: any) => {
      if (busy && last(method) === failing) {
        busy = false;
        throw error;
      }
      return usual(method, body);
    }) as any);
    await openPage();
    if (!printing) noPrint();
    fireEvent.click(await ready('200'));
    await press(/^Pay /);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The server is busy. Try again in a moment. Payment was not taken.');
    expect(alert).not.toHaveTextContent('1205');
    await ready(/^Pay /);
    expect(screen.getByLabelText('Cash received')).toHaveValue(200); // nothing to type again
    await press(/^Pay /);
    expect(await screen.findByTestId('payment-change-due')).toHaveTextContent('75');
    // Paper that came out is not printed twice.
    expect(sequence()).toEqual(printing ? ['make_invoice', 'print', 'make_invoice'] : ['make_invoice']);
    expect(makeInvoice().slice(-1)[0].submit_invoice).toBe(1);
  });

  describe('when the first payment went through but was answered with an error', () => {
    const loseAnswer = (payments: object[], docstatus = 1) => {
      const usual = vi.mocked(call.post).getMockImplementation()!;
      vi.mocked(call.post).mockImplementation((async (method: string, body: any) => {
        await usual(method, body);
        if (last(method) !== 'make_invoice') return {};
        Object.assign(server.bill, { docstatus, payments });
        throw new TypeError('Failed to fetch');
      }) as any);
    };
    const payWith200 = async () => {
      await openPage();
      noPrint();
      fireEvent.click(await ready('200'));
      await press(/^Pay /);
    };

    /* Another till can send the same rows, so a closed bill does not say whose payment it holds. */
    const withChange = /^If you took this cash, give \u2068.*75.*\u2069 change\. If another till took it, give the customer's money back\.$/;
    const alreadyPaid = async (advice: RegExp | string = withChange) => {
      expect(await screen.findByRole('heading', { name: 'This bill is already paid' })).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(advice);
      expect(screen.getByText('INV-1')).toBeInTheDocument();
      // The change is only told with its condition, never as a fact.
      expect(screen.queryByTestId('payment-change-due')).toBeNull();
    };

    it('shows the bill, the amount and what to do with the change', async () => {
      loseAnswer([{ mode_of_payment: 'Cash', amount: 200 }]);
      await payWith200();
      await alreadyPaid();
      expect(makeInvoice()).toHaveLength(1);
    });

    it('counts it as paid when part was paid online with the same method', async () => {
      server.subtotal = 52;
      server.paid_online = 42;
      loseAnswer([
        { mode_of_payment: 'Credit Card', amount: 42, reference_no: 'urysquare:PAY-1' },
        { mode_of_payment: 'Credit Card', amount: 10 },
      ]);
      await openPage();
      noPrint();
      await ready(/^Pay .*10$/);
      fireEvent.click(screen.getByRole('radio', { name: 'Credit Card' }));
      await press(/^Pay .*10$/);
      await alreadyPaid('If you took this payment, you are done. If another till took it, do not keep a second payment.');
      expect(makeInvoice()).toHaveLength(1);
    });

    it('looks before it sends a second one', async () => {
      loseAnswer([{ mode_of_payment: 'Cash', amount: 200 }]);
      const usual = vi.mocked(call.get).getMockImplementation()!;
      let down = false;
      vi.mocked(call.get).mockImplementation((async (method: string, args: any) => {
        if (down && last(method) === 'get') {
          down = false; // cannot tell right after the payment
          throw new TypeError('Failed to fetch');
        }
        return usual(method, args);
      }) as any);
      await openPage();
      noPrint();
      fireEvent.click(await ready('200'));
      const send = vi.mocked(call.post).getMockImplementation()!;
      vi.mocked(call.post).mockImplementation(((method: string, body: any) => {
        down = true;
        return send(method, body);
      }) as any);
      await press(/^Pay /);
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      await press(/^Pay /);
      await alreadyPaid();
      expect(makeInvoice()).toHaveLength(1);
    });

    it.each([
      ['someone else took another payment', [{ mode_of_payment: 'Credit Card', amount: 125 }], 1],
      ['the bill was cancelled', [{ mode_of_payment: 'Cash', amount: 200 }], 2],
    ])('does not call it paid when %s', async (_why, payments, docstatus) => {
      loseAnswer(payments, docstatus);
      await payWith200();
      expect(await screen.findByText('This bill is already closed')).toBeInTheDocument();
      expect(screen.queryByTestId('payment-change-due')).toBeNull();
    });
  });

  it('says the payment may have gone through when no answer comes, and keeps Pay to look again', async () => {
    const read = vi.mocked(call.get).getMockImplementation()!;
    let offline = false;
    const lost = { httpStatus: 0, message: 'Network Error' };
    vi.mocked(call.get).mockImplementation(((method: string, args: any) =>
      offline ? Promise.reject(lost) : read(method, args)) as any);
    vi.mocked(call.post).mockImplementation((async () => {
      offline = true;
      throw lost;
    }) as any);
    await openPage();
    noPrint();
    await press(/^Pay /);
    const message = 'No answer from the server. The payment may have gone through. Tap Pay to check the bill and try again.';
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
    const reads = vi.mocked(call.get).mock.calls.length;
    await press(/^Pay /);
    await waitFor(() => expect(vi.mocked(call.get).mock.calls.length).toBeGreaterThan(reads + 1));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
    // It looked first, and sent nothing again without an answer.
    expect(call.post).toHaveBeenCalledTimes(1);
  });

  it('says that it is still working when the server takes long', async () => {
    await openPage();
    noPrint();
    await ready(/^Pay /);
    vi.mocked(call.post).mockImplementation(() => new Promise(() => {}) as any);
    vi.useFakeTimers();
    try {
      fireEvent.click(button(/^Pay /));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByText('Do not close this page.')).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(8000));
      expect(screen.getByText('Still working. Do not close this page.')).toBeInTheDocument();
      expect(button('Processing...')).toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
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

describe('whose drawer', () => {
  const shift = (user: string, full_name: string) => ({ name: user, user, full_name, pos_profile: 'Main', period_start_date: '2026-12-31 09:00:00' });
  const [asha, nur] = [shift('asha@x', 'Asha'), shift('nur@x', 'Nur')];
  const openWith = async (sharedShifts: typeof asha[]) => {
    render(
      <TillContext.Provider value={{ sharedShifts, branches: [], branch: null, changeBranch: async () => {} }}>
        <MemoryRouter initialEntries={['/orders/INV-1/pay']}>
          <Routes><Route path="/orders/:invoice/pay" element={<Payment />} /></Routes>
        </MemoryRouter>
      </TillContext.Provider>
    );
    await screen.findByRole('region', { name: 'Bill' });
  };

  it('is that of the shift a manager works on, whatever cashier the bill has', async () => {
    server.bill.cashier = 'nur@x';
    await openWith([asha]);
    expect(await screen.findByTestId('cash-drawer')).toHaveTextContent("Put cash in Asha's drawer.");
  });

  it('is that of the cashier of the bill when there are several', async () => {
    Object.assign(env.profile, { multiple_cashier: 1, owner: 'asha@x' });
    server.bill.cashier = 'nur@x';
    await openWith([asha, nur]);
    expect(await screen.findByTestId('cash-drawer')).toHaveTextContent("Nur's drawer");
  });

  it('is that of the main cashier for a bill without one', async () => {
    Object.assign(env.profile, { multiple_cashier: 1, owner: 'asha@x' });
    await openWith([nur, asha]);
    expect(await screen.findByTestId('cash-drawer')).toHaveTextContent("Asha's drawer");
  });

  it('is not said on an own shift', async () => {
    await openWith([]);
    expect(screen.queryByTestId('cash-drawer')).toBeNull();
  });
});

describe('ERPNext points already on a bill', () => {
  it('can be taken off where the loyalty panel is not shown', async () => {
    server.points = 20;
    vi.mocked(call.post).mockImplementation((async (method: string) => {
      if (method === 'ury.loyalty.api.remove') server.points = 0;
      return { message: { ok: true } };
    }) as any);
    await openPage();
    fireEvent.click(await screen.findByTestId('points-on-bill-remove'));
    await waitFor(() => expect(screen.queryByTestId('points-on-bill-remove')).toBeNull());
    expect(vi.mocked(call.post)).toHaveBeenCalledWith('ury.loyalty.api.remove', { order: 'INV-1' });
  });
});
