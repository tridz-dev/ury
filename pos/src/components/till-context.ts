import { createContext, useContext } from 'react';
import type { OpenPosOpeningEntry } from '../lib/pos-closing-api';

export interface TillContextValue {
  /** The open shifts of others that a manager works on; empty on an own shift. */
  sharedShifts: OpenPosOpeningEntry[];
  /** The user's branches; one or none means there is nothing to choose. */
  branches: string[];
  branch: string | null;
  /** Works in `branch` from now on. Rejects when the server refuses. */
  changeBranch: (branch: string) => Promise<void>;
}

export const TillContext = createContext<TillContextValue>({
  sharedShifts: [],
  branches: [],
  branch: null,
  changeBranch: async () => {},
});

export const useTill = () => useContext(TillContext);

export const shiftName = (shift: OpenPosOpeningEntry) => shift.full_name || shift.user;
