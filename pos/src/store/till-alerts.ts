import { create } from 'zustand';

export interface TillAlert {
  id: number;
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
      alerts: [{ id: ++next, message, at }, ...s.alerts].slice(0, KEPT),
      unread: Math.min(s.unread + 1, KEPT),
    }));
    return true;
  },
  clear: () => set({ alerts: [], unread: 0 }),
  reset: () => {
    told.clear();
    set({ alerts: [], unread: 0 });
  },
}));
