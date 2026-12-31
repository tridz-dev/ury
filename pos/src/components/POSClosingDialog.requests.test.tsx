import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import POSClosingDialog from './POSClosingDialog';

// Every request the screen makes, through the real pos-closing-api.
const { gets, writes, profile, session, server } = vi.hoisted(() => ({
  gets: [] as [string, unknown][],
  writes: [] as unknown[][],
  profile: { name: 'Till', company: 'Co', owner: 'main@x', multiple_cashier: 0, role_allowed_for_billing: [] },
  session: { masked: false, user: { name: 'cashier@x', full_name: 'Cash Ier', roles: ['URY Cashier'] } },
  server: { entries: [] as unknown[], owner: 'main@x', people: null as unknown },
}));

const entry = (name: string, user: string, start: string) => ({
  name,
  user,
  period_start_date: start,
  pos_profile: 'Till',
});
const own = entry('OPE-OWN', 'cashier@x', '2026-12-31 09:00:00');

/** What each cashier sold; a mix-up of cashiers shows up in the amounts. */
const sales: Record<string, number> = { 'cashier@x': 250, 'other@x': 700, 'manager@x': 40 };
const openings: Record<string, number> = { 'OPE-OWN': 100, 'OPE-OTHER': 30, 'OPE-MGR': 5 };

vi.mock('@ury/core', () => ({
  shouldMaskAmounts: () => session.masked,
  formatCurrency: (n: number) => `AED ${n}`,
  call: {
    get: vi.fn(async (method: string, args?: Record<string, string>) => {
      gets.push([method, args]);
      if (method.endsWith('get_open_pos_opening_entries')) return { message: server.entries };
      if (method.endsWith('get_server_time')) return { message: '2026-12-31T21:30:15.5' };
      if (method.endsWith('getPosProfile')) return { message: { owner: server.owner, multiple_cashier: 1 } };
      if (method.endsWith('get_unpaid_bill_count')) return { message: 0 };
      if (method.endsWith('get_shift_people')) {
        if (!server.people) throw new Error('offline');
        return { message: server.people };
      }
      const amount = sales[args!.user];
      const invoice = {
        name: 'INV',
        grand_total: amount,
        net_total: amount - 10,
        total_qty: 3,
        change_amount: 0,
        account_for_change_amount: 'Cash - C',
        taxes: [],
        payments: [{ mode_of_payment: 'Cash', amount, account: 'Cash - C' }],
      };
      return { message: [invoice] };
    }),
  },
  db: {
    getDoc: vi.fn(async (_doctype: string, name: string) => ({
      name,
      balance_details: [{ mode_of_payment: 'Cash', opening_amount: openings[name] }],
    })),
    createDoc: vi.fn(async (doctype: string, body: unknown) => {
      writes.push(['create', doctype, body]);
      return { name: 'CLOSE-1' };
    }),
    updateDoc: vi.fn(async (doctype: string, name: string, body: unknown) => {
      writes.push(['update', doctype, name, body]);
      return { name };
    }),
  },
}));
vi.mock('../store/pos-store', () => ({ usePOSStore: () => ({ posProfile: profile }) }));
vi.mock('../store/root-store', () => ({ useRootStore: () => session }));
vi.mock('../i18n', () => ({
  getActiveLanguage: () => 'en',
  getActiveDirection: () => 'ltr',
  t: (key: string, params?: Record<string, string>) =>
    params ? `${key} ${Object.values(params).join(' ')}` : key,
}));
vi.mock('../lib/checklist-api', () => ({ getChecklist: async () => ({ logStatus: 'Complete' }) }));

const closeShift = async (counted: string) => {
  const input = await screen.findByRole('spinbutton');
  fireEvent.change(input, { target: { value: counted } });
  fireEvent.click(screen.getByRole('button', { name: 'pos_closing.submit' }));
  fireEvent.click(await screen.findByRole('button', { name: 'pos_closing.confirm_submit' }));
  await waitFor(() => expect(writes).toHaveLength(2));
};

const closing = (opening: number, sale: number, counted: number) => ({
  payment_reconciliation: [
    {
      mode_of_payment: 'Cash',
      opening_amount: opening,
      expected_amount: opening + sale,
      closing_amount: counted,
      difference: counted - opening - sale,
    },
  ],
  grand_total: sale,
  net_total: sale - 10,
  total_quantity: 3,
  docstatus: 0,
});

const mainBody = (name: string, user: string, start: string) => ({
  pos_profile: 'Till',
  pos_opening_entry: name,
  user,
  company: 'Co',
  period_start_date: start,
  period_end_date: '2026-12-31 21:30:15',
  posting_date: '2026-12-31',
  posting_time: '21:30:15',
});

const subBody = (name: string, user: string, start: string) => ({
  pos_profile: 'Till',
  pos_opening_entry: name,
  user,
  period_start_date: start,
  period_end_date: '2026-12-31 21:30:15',
});

const sent = (suffix: string) => gets.filter(([m]) => m.endsWith(suffix)).map(([, args]) => args);

beforeEach(() => {
  gets.length = 0;
  writes.length = 0;
  profile.multiple_cashier = 0;
  session.masked = false;
  session.user = { name: 'cashier@x', full_name: 'Cash Ier', roles: ['URY Cashier'] };
  server.entries = [own];
  server.owner = 'main@x';
  server.people = { taken: [], given_back: [], cancelled: [] };
});

// The bodies below were recorded from the screen before the shift picker existed.
describe('a cashier closing their own shift sends what it always sent', () => {
  it('POS Closing Entry', async () => {
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    await closeShift('340');

    expect(sent('pos_closing_entry.get_invoices')).toEqual([
      { start: own.period_start_date, end: '2026-12-31 21:30:15', pos_profile: 'Till', user: 'cashier@x' },
    ]);
    expect(JSON.stringify(writes)).toBe(
      JSON.stringify([
        [
          'create',
          'POS Closing Entry',
          { ...mainBody('OPE-OWN', 'cashier@x', own.period_start_date), ...closing(100, 250, 340) },
        ],
        ['update', 'POS Closing Entry', 'CLOSE-1', { docstatus: 1 }],
      ]),
    );
  });

  it('Sub POS Closing', async () => {
    profile.multiple_cashier = 1;
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    await closeShift('340');

    expect(JSON.stringify(writes)).toBe(
      JSON.stringify([
        [
          'create',
          'Sub POS Closing',
          { ...subBody('OPE-OWN', 'cashier@x', own.period_start_date), ...closing(100, 250, 340) },
        ],
        ['update', 'Sub POS Closing', 'CLOSE-1', { docstatus: 1 }],
      ]),
    );
  });
});

describe("a manager closing a shift a cashier left open", () => {
  const theirs = entry('OPE-OTHER', 'other@x', '2026-12-30 08:00:00');
  const mine = entry('OPE-MGR', 'manager@x', '2026-12-31 07:00:00');
  const manager = { name: 'manager@x', full_name: 'Man Ager', roles: ['URY Manager'] };
  const pick = async (cashier: string) =>
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(cashier) }));

  const third = entry('OPE-THIRD', 'third@x', '2026-12-30 10:00:00');

  beforeEach(() => {
    session.user = manager;
    server.entries = [theirs, third];
  });

  it('opens straight on the only open shift', async () => {
    server.entries = [theirs];
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    await screen.findByRole('spinbutton');

    expect(screen.getByTestId('closing-shift-owner')).toHaveTextContent('other@x');
    expect(screen.queryByText('pos_closing.choose_shift')).toBeNull();
  });

  it('reads and sends nothing until a shift is chosen', async () => {
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    await screen.findByRole('button', { name: /other@x/ });

    expect(screen.getByRole('button', { name: 'pos_closing.submit' })).toBeDisabled();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(sent('pos_closing_entry.get_invoices')).toEqual([]);
  });

  it("uses the cashier's figures, shift and name", async () => {
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    await pick('other@x');
    await closeShift('700');

    expect(sent('pos_closing_entry.get_invoices')).toEqual([
      { start: theirs.period_start_date, end: '2026-12-31 21:30:15', pos_profile: 'Till', user: 'other@x' },
    ]);
    expect(writes[0]).toEqual([
      'create',
      'POS Closing Entry',
      { ...mainBody('OPE-OTHER', 'other@x', theirs.period_start_date), ...closing(30, 700, 700) },
    ]);
  });

  it('switching shifts drops what was counted for the other one', async () => {
    server.entries = [mine, theirs];
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    fireEvent.change(await screen.findByRole('spinbutton'), { target: { value: '999' } });
    await pick('other@x');
    await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue(null));
    await closeShift('1');

    expect(writes[0][2]).toMatchObject({
      pos_opening_entry: 'OPE-OTHER',
      user: 'other@x',
      ...closing(30, 700, 1),
    });
  });

  it("chooses sub closing by the shift's cashier, not the manager", async () => {
    profile.multiple_cashier = 1;
    server.owner = 'manager@x';
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    await pick('other@x');
    await closeShift('700');

    expect(writes[0]).toEqual([
      'create',
      'Sub POS Closing',
      { ...subBody('OPE-OTHER', 'other@x', theirs.period_start_date), ...closing(30, 700, 700) },
    ]);
    expect(sent('sub_pos_closing.get_pos_invoices')).toMatchObject([{ user: 'other@x' }]);
  });

  it("chooses main closing for the main cashier's shift", async () => {
    profile.multiple_cashier = 1;
    server.owner = 'other@x';
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    await pick('other@x');
    await closeShift('700');

    expect(writes[0][1]).toBe('POS Closing Entry');
    expect(writes[0][2]).toMatchObject({ user: 'other@x' });
  });

  it('opens on the shift picked in Sessions', async () => {
    server.entries = [mine, theirs];
    render(<POSClosingDialog open onOpenChange={() => {}} openingEntryName="OPE-OTHER" />);
    await closeShift('700');

    expect(writes[0][2]).toMatchObject({ pos_opening_entry: 'OPE-OTHER', user: 'other@x' });
  });

  it('never falls back to another shift when the picked one is gone', async () => {
    server.entries = [mine];
    render(<POSClosingDialog open onOpenChange={() => {}} openingEntryName="OPE-OTHER" />);

    await screen.findByText('pos_closing.no_open_entry');
    expect(screen.getByRole('button', { name: 'pos_closing.submit' })).toBeDisabled();
    expect(sent('pos_closing_entry.get_invoices')).toEqual([]);
  });

  it('a cashier only ever gets their own, even if more is returned', async () => {
    session.user = { name: 'cashier@x', full_name: 'Cash Ier', roles: ['URY Cashier'] };
    server.entries = [theirs, own];
    render(<POSClosingDialog open onOpenChange={() => {}} openingEntryName="OPE-OTHER" />);

    await screen.findByText('pos_closing.no_open_entry');
    expect(screen.queryByRole('button', { name: /other@x/ })).toBeNull();
  });
});

describe('the last question shows what will be saved', () => {
  const askToClose = () => {
    fireEvent.click(screen.getByRole('button', { name: 'pos_closing.submit' }));
    return screen.getByTestId('closing-review');
  };
  const goBack = () => fireEvent.click(screen.getByRole('button', { name: 'pos_closing.confirm_back' }));

  it('counted, expected and difference; an uncounted or emptied row is saved as 0', async () => {
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    const input = await screen.findByRole('spinbutton');
    expect(askToClose()).toHaveTextContent('Cashpos_closing.saved_as_zeroAED 350pos_closing.short AED 350');
    goBack();

    fireEvent.change(input, { target: { value: '340' } });
    expect(askToClose()).toHaveTextContent('CashAED 340AED 350pos_closing.short AED 10');
    goBack();

    fireEvent.change(input, { target: { value: '' } });
    expect(askToClose()).toHaveTextContent('pos_closing.saved_as_zero');

    fireEvent.click(screen.getByRole('button', { name: 'pos_closing.confirm_submit' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[0][2]).toEqual({
      ...mainBody('OPE-OWN', 'cashier@x', own.period_start_date),
      ...closing(100, 250, 0),
    });
  });

  it('leaves expected and difference out when the profile hides them', async () => {
    session.masked = true;
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    await screen.findByRole('spinbutton');

    const review = askToClose();
    expect(review.querySelectorAll('thead th')).toHaveLength(2);
    expect(review).not.toHaveTextContent('AED');
  });
});

it("says since when, as a time for a shift that began today", async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T18:00:00') });
  try {
    render(<POSClosingDialog open onOpenChange={() => {}} />);
    expect(await screen.findByTestId('closing-shift-owner')).toHaveTextContent(
      'pos_closing.since Cash Ier 9:00 AM',
    );
  } finally {
    vi.useRealTimers();
  }
});

describe('what others did on the shift', () => {
  const omar = (amount: number) => ({ full_name: 'Omar', payments: [{ mode_of_payment: 'Cash', amount }] });
  const open = async () => {
    render(<POSClosingDialog open onOpenChange={vi.fn()} canViewOrders={false} />);
    await screen.findByRole('spinbutton');
  };

  it('is named under the counts and changes no total', async () => {
    server.people = {
      taken: [omar(120)],
      given_back: [omar(20)],
      cancelled: [
        { name: 'INV-7', amount: 60, full_name: 'Omar', after_payment: 1, methods: ['Cash', 'Card'] },
        { name: 'INV-8', amount: 15, full_name: 'Asha', after_payment: 0, methods: [] },
      ],
    };
    await open();
    const money = screen.getByTestId('closing-taken-by');
    expect(money).toHaveTextContent('pos_closing.taken_by OmarCash AED 120');
    expect(money).toHaveTextContent('pos_closing.given_back_by OmarCash AED 20');
    const [paid, unpaid] = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(paid).toBe('INV-7, Omarpos_closing.cancelled_after_payment, Cash, Card AED 60');
    expect(unpaid).toBe('INV-8, Ashapos_closing.cancelled_before_closing AED 15');
    expect(screen.getByText('pos_closing.cancelled_not_included')).toBeInTheDocument();
    await closeShift('350');
    expect(writes[0][2]).toMatchObject(closing(100, 250, 350));
  });

  it('shows no amounts to a role that must not see them', async () => {
    session.masked = true;
    server.people = { taken: [omar(120)], given_back: [], cancelled: [{ name: 'INV-7', amount: 60, full_name: 'Omar', after_payment: 1, methods: ['Cash', 'Card'] }] };
    await open();
    expect(screen.getByTestId('closing-taken-by')).toHaveTextContent('OmarCash');
    expect(document.body).not.toHaveTextContent('AED 120');
    expect(document.body).not.toHaveTextContent('AED 60');
  });

  it('does not hold up the closing when it cannot be read', async () => {
    server.people = null;
    await open();
    expect(screen.getByText('pos_closing.people_unknown')).toBeInTheDocument();
    await closeShift('350');
  });

  it('says who counts only on the shift of someone else', async () => {
    await open();
    expect(screen.queryByTestId('closing-counted-by')).toBeNull();
  });

  it('names a manager who counts, also in the last question', async () => {
    session.user = { name: 'manager@x', full_name: 'Man Ager', roles: ['URY Manager'] };
    await open();
    expect(screen.getByTestId('closing-counted-by')).toHaveTextContent('Man Ager');
    fireEvent.click(screen.getByRole('button', { name: 'pos_closing.submit' }));
    expect(screen.getAllByText('pos_closing.counted_by Man Ager')).toHaveLength(2);
  });
});
