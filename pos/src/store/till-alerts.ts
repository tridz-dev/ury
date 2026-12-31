import { create } from 'zustand';

export interface TillAlert {
  id: number;
  message: string;
  at: Date;
}

const KEPT = 50;
let next = 0;

/**
 * What the till has already warned about in a passing message: a ticket a kitchen did not get, an order
 * not sent. Kept here so the cashier can read it again. Nothing is asked of the server.
 */
export const useTillAlerts = create<{
  alerts: TillAlert[];
  add: (message: string) => void;
  clear: () => void;
}>()((set) => ({
  alerts: [],
  add: (message) => set((s) => ({ alerts: [{ id: ++next, message, at: new Date() }, ...s.alerts].slice(0, KEPT) })),
  clear: () => set({ alerts: [] }),
}));
