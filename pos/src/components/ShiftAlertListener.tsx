import { useEffect } from 'react';
import { call, getRealtimeSocket } from '@ury/core';
import type { Socket } from 'socket.io-client';
import { useRootStore } from '../store/root-store';
import { useTillAlerts } from '../store/till-alerts';
import { fetchServerTimeOffsetMs } from '../lib/table-attention';

const CLOSING = 'POS Closing Entry';
// The socket says when a notification comes. Nothing says when a closing is settled, so ask again.
const ASK_AGAIN_MS = 60 * 1000;
const NOTICE = 'notice:';

interface Notice {
  name: string;
  subject: string;
  creation: string;
  document_name: string;
}

interface Closing {
  name: string;
  docstatus: number;
  status: string;
}

const list = async <T,>(args: Record<string, unknown>): Promise<T[]> =>
  (await call.get<{ message?: T[] }>('frappe.client.get_list', args)).message ?? [];

/** The closings that no longer wait for anyone. None, if they cannot be read. */
async function settled(names: string[]): Promise<Set<string>> {
  try {
    const rows = await list<Closing>({
      doctype: CLOSING,
      fields: JSON.stringify(['name', 'docstatus', 'status']),
      filters: JSON.stringify([['name', 'in', names]]),
      limit_page_length: names.length,
    });
    return new Set(
      rows.filter((c) => c.docstatus === 2 || (c.docstatus === 1 && c.status === 'Submitted')).map((c) => c.name),
    );
  } catch {
    return new Set();
  }
}

/** What the bell should show of the closings now. */
async function unsettled(user: string) {
  const notices = await list<Notice>({
    doctype: 'Notification Log',
    fields: JSON.stringify(['name', 'subject', 'creation', 'document_name']),
    filters: JSON.stringify([
      ['for_user', '=', user],
      ['document_type', '=', CLOSING],
      ['read', '=', 0],
    ]),
    order_by: 'creation desc',
    limit_page_length: 20,
  });
  if (!notices.length) return [];
  const done = await settled([...new Set(notices.map((n) => n.document_name))]);
  // `creation` is the site's wall time: take off how far that is from this device's.
  const offset = await fetchServerTimeOffsetMs();
  // Oldest first, as each one goes on top.
  return notices
    .filter((n) => !done.has(n.document_name))
    .reverse()
    .map((n) => ({
      key: NOTICE + n.name,
      subject: n.subject,
      at: new Date(new Date(n.creation.split('.')[0].replace(' ', 'T')).getTime() - offset),
    }));
}

/** Headless: a manager's unread alerts about a stuck or held shift closing, shown in the header bell while they wait. */
const ShiftAlertListener: React.FC = () => {
  const user = useRootStore((state) => state.user);
  const manager = user?.roles?.includes('URY Manager') ? user.name : null;

  useEffect(() => {
    if (!manager) return;
    let socket: Socket | null = null;
    let cancelled = false;
    let latest = 0;
    const ask = async () => {
      const mine = ++latest;
      try {
        const rows = await unsettled(manager);
        // A slower, older answer must not undo a newer one.
        if (cancelled || mine !== latest) return;
        const bell = useTillAlerts.getState();
        bell.keepOnly(NOTICE, new Set(rows.map((r) => r.key)));
        rows.forEach((r) => bell.add(r.subject, r.key, r.at));
      } catch (error) {
        console.error('Failed to read shift alerts:', error);
      }
    };
    ask();
    const timer = window.setInterval(ask, ASK_AGAIN_MS);
    getRealtimeSocket()
      .then((s) => {
        if (cancelled) return;
        socket = s;
        s.on('notification', ask);
      })
      .catch((error) => console.error('Failed to subscribe to notifications:', error));
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      socket?.off('notification', ask);
    };
  }, [manager]);

  return null;
};

export default ShiftAlertListener;
