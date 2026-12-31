import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get, socket, me } = vi.hoisted(() => ({
  get: vi.fn(),
  socket: { on: vi.fn(), off: vi.fn() },
  me: { user: null as null | { name: string; roles: string[] } },
}));
vi.mock('@ury/core', () => ({ call: { get }, getRealtimeSocket: () => Promise.resolve(socket) }));
const offset = vi.hoisted(() => ({ ms: 0 }));
vi.mock('../lib/table-attention', () => ({ fetchServerTimeOffsetMs: () => Promise.resolve(offset.ms) }));
vi.mock('../store/root-store', () => ({ useRootStore: (pick: (s: unknown) => unknown) => pick(me) }));

import ShiftAlertListener from './ShiftAlertListener';
import { useTillAlerts } from '../store/till-alerts';

const row = (name: string, closing: string, subject: string) =>
  ({ name, document_name: closing, subject, creation: '2026-12-30 23:10:00' });

/** The unread notices, and where the closings they are about stand. */
function server(notices: unknown[], closings: unknown[] | Error) {
  get.mockImplementation((_method: string, args: { doctype: string }) => {
    if (args.doctype === 'Notification Log') return Promise.resolve({ message: notices });
    return closings instanceof Error ? Promise.reject(closings) : Promise.resolve({ message: closings });
  });
}
const bell = () => useTillAlerts.getState().alerts.map((a) => a.message);

describe('ShiftAlertListener', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTillAlerts.getState().reset();
    offset.ms = 0;
    me.user = { name: 'manager@example.com', roles: ['URY Manager'] };
  });

  it("puts a manager's unread shift alerts in the bell, newest first, with their own time", async () => {
    server(
      [row('n2', 'CLO-2', 'Shift closing CLO-2 waits for you'), row('n1', 'CLO-1', 'Shift closing CLO-1 is still waiting')],
      [{ name: 'CLO-1', docstatus: 1, status: 'Queued' }, { name: 'CLO-2', docstatus: 0, status: 'Draft' }],
    );
    render(<ShiftAlertListener />);
    await waitFor(() => expect(bell()).toEqual(['Shift closing CLO-2 waits for you', 'Shift closing CLO-1 is still waiting']));
    expect(useTillAlerts.getState().alerts[0].at.getDate()).toBe(30);
    expect(JSON.parse(get.mock.calls[0][1].filters)).toEqual([
      ['for_user', '=', 'manager@example.com'],
      ['document_type', '=', 'POS Closing Entry'],
      ['read', '=', 0],
    ]);
  });

  it('leaves out a closing that was booked or cancelled since', async () => {
    server(
      [row('n1', 'CLO-1', 'booked'), row('n2', 'CLO-2', 'cancelled'), row('n3', 'CLO-3', 'failed')],
      [{ name: 'CLO-1', docstatus: 1, status: 'Submitted' }, { name: 'CLO-2', docstatus: 2, status: 'Cancelled' },
        { name: 'CLO-3', docstatus: 1, status: 'Failed' }],
    );
    render(<ShiftAlertListener />);
    await waitFor(() => expect(bell()).toEqual(['failed']));
  });

  it('shows them all when the closings cannot be read', async () => {
    server([row('n1', 'CLO-1', 'held')], new Error('403'));
    render(<ShiftAlertListener />);
    await waitFor(() => expect(bell()).toEqual(['held']));
  });

  it('adds a new one when the server says there is a notification, and no old one twice', async () => {
    server([row('n1', 'CLO-1', 'one')], []);
    render(<ShiftAlertListener />);
    await waitFor(() => expect(socket.on).toHaveBeenCalledWith('notification', expect.any(Function)));
    await waitFor(() => expect(bell()).toEqual(['one']));
    server([row('n2', 'CLO-2', 'two'), row('n1', 'CLO-1', 'one')], []);
    socket.on.mock.calls[0][1]();
    await waitFor(() => expect(bell()).toEqual(['two', 'one']));
  });

  it("reads the server's time as the site's, not this device's", async () => {
    // The site's clock is two and a half hours ahead of the till's.
    offset.ms = 150 * 60 * 1000;
    server([row('n1', 'CLO-1', 'one')], []);
    render(<ShiftAlertListener />);
    await waitFor(() => expect(bell()).toEqual(['one']));
    expect(useTillAlerts.getState().alerts[0].at).toEqual(new Date(2026, 11, 30, 20, 40));
  });

  it('takes a settled closing out of the open bell, and leaves the other warnings', async () => {
    useTillAlerts.getState().add('kitchen');
    server([row('n2', 'CLO-2', 'two'), row('n1', 'CLO-1', 'one')], []);
    render(<ShiftAlertListener />);
    await waitFor(() => expect(bell()).toEqual(['two', 'one', 'kitchen']));
    server([row('n2', 'CLO-2', 'two'), row('n1', 'CLO-1', 'one')], [{ name: 'CLO-1', docstatus: 1, status: 'Submitted' }]);
    await waitFor(() => expect(socket.on).toHaveBeenCalled());
    socket.on.mock.calls[0][1]();
    await waitFor(() => expect(bell()).toEqual(['two', 'kitchen']));
    expect(useTillAlerts.getState().unread).toBe(2);
    // The notice itself has gone: read, or deleted.
    server([], []);
    socket.on.mock.calls[0][1]();
    await waitFor(() => expect(bell()).toEqual(['kitchen']));
    expect(useTillAlerts.getState().unread).toBe(1);
  });

  it('looks again within a minute, as settling a closing sends no notification', async () => {
    const every = vi.spyOn(window, 'setInterval');
    server([], []);
    render(<ShiftAlertListener />);
    expect(every.mock.calls.some(([, ms]) => ms === 60_000)).toBe(true);
    every.mockRestore();
  });

  it('asks nothing for a cashier', async () => {
    me.user = { name: 'cashier@example.com', roles: ['URY Cashier'] };
    render(<ShiftAlertListener />);
    await new Promise((r) => setTimeout(r, 0));
    expect(get).not.toHaveBeenCalled();
  });
});
