import { create } from 'zustand';

export interface TillAlert {
  id: number;
  key?: string;
  message: string;
  at: Date;
}

const KEPT = 50;
let next = 0;
const told = new Set<string>();

/**
 * What the till has already warned about in a passing message: a ticket a kitchen did not get, an order
 * not sent, a shift the books did not take. Kept here so it can be read again.
 */
export const useTillAlerts = create<{
  alerts: TillAlert[];
  /** How many came since the list was last opened. */
  unread: number;
  markRead: () => void;
  /** With a key, one piece of news is added once, cleared or not. False if it was already told. */
  add: (message: string, key?: string, at?: Date) => boolean;
  /** Takes out the alerts of one kind (keys starting with `prefix`) that are not in `keys`. */
  keepOnly: (prefix: string, keys: Set<string>) => void;
  clear: () => void;
  /** Forgets what was told as well. */
  reset: () => void;
}>()((set) => ({
  alerts: [],
  unread: 0,
  markRead: () => set({ unread: 0 }),
  add: (message, key, at = new Date()) => {
    if (key) {
      if (told.has(key)) return false;
      told.add(key);
    }
    set((s) => ({
      alerts: [{ id: ++next, key, message, at }, ...s.alerts].slice(0, KEPT),
      unread: Math.min(s.unread + 1, KEPT),
    }));
    return true;
  },
  keepOnly: (prefix, keys) =>
    set((s) => {
      const gone = s.alerts.filter((a) => a.key?.startsWith(prefix) && !keys.has(a.key));
      if (!gone.length) return s;
      gone.forEach((a) => told.delete(a.key as string));
      // The unread ones are on top.
      const unread = s.unread - s.alerts.slice(0, s.unread).filter((a) => gone.includes(a)).length;
      return { alerts: s.alerts.filter((a) => !gone.includes(a)), unread };
    }),
  clear: () => set({ alerts: [], unread: 0 }),
  reset: () => {
    told.clear();
    set({ alerts: [], unread: 0 });
  },
}));
