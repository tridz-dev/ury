import { isServerAnswer } from '@ury/core';
import type { POSInvoice, SyncOrderRequest } from './order-api';
import { NoAnswerError } from './time-limit';
import type { Customer } from '../store/pos-store';

/**
 * A send of an order that has no clear answer yet. It is kept, also over a page reload, until the server
 * says what became of it: asking again with the same request (and `request_id`) returns the first result
 * instead of making a second order.
 */
export interface PendingSend {
  request: SyncOrderRequest;
  intent: 'send' | 'pay' | 'later';
  user: string;
  at: number;
  /** False while the first send is still on its way. */
  unclear: boolean;
  /** Nothing was saved, but the register was away or on another order by then: the dishes wait here. */
  refused?: boolean;
  /** The server's words about the last try, if it sent any. */
  detail?: string;
  /** The register as it was sent, to put the dishes back if the server did not take them. */
  cart: Record<string, unknown>;
}

const KEY = 'ury-pos:unconfirmed-send';
const KEEP_MS = 12 * 60 * 60_000;

/** After this it is neither sent again nor left in the storage of the till. */
export const isExpired = (pending: { at: number }, now = Date.now()) => now - pending.at > KEEP_MS;

/** The customer's id is enough to send the order: the name and phone stay out of the storage of a shared till. */
const withoutPersonalData = (pending: PendingSend): PendingSend => {
  const customer = pending.cart.selectedCustomer as Customer | null | undefined;
  const invoice = (pending.cart.tableOrder as { message?: POSInvoice } | null | undefined)?.message;
  return {
    ...pending,
    cart: {
      ...pending.cart,
      selectedCustomer: customer ? { id: customer.id, name: customer.id, phone: '' } : null,
      tableOrder: invoice
        ? {
            message: {
              name: invoice.name,
              order_type: invoice.order_type,
              restaurant_table: invoice.restaurant_table,
              custom_merged_tables: invoice.custom_merged_tables,
            },
          }
        : null,
    },
  };
};

export function loadPendingSend(): PendingSend | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as PendingSend | null;
    if (!saved?.request?.request_id) return null;
    if (isExpired(saved)) {
      localStorage.removeItem(KEY);
      return null;
    }
    // Whatever was on its way when the page closed has lost its answer.
    return { ...saved, unclear: true };
  } catch {
    return null;
  }
}

export function storePendingSend(pending: PendingSend | null): void {
  try {
    if (pending) localStorage.setItem(KEY, JSON.stringify(withoutPersonalData(pending)));
    else localStorage.removeItem(KEY);
  } catch (error) {
    // Without storage the send is still kept while the page stays open.
    console.error('Could not keep the unconfirmed order:', error);
  }
}

/** A request that may still have been carried out: no answer, a timeout or a crash. */
export const isUnanswered = (error: unknown): boolean => {
  if (error instanceof NoAnswerError) return true;
  const status = (error as { httpStatus?: unknown } | null)?.httpStatus;
  return typeof status === 'number' && (status === 408 || status === 500 || !isServerAnswer(error));
};

/**
 * Whether an error says that nothing was saved. To a first send the server's refusal does. To a repeat it
 * says nothing about the first one, which may still be running ("still in progress"): only a failed kitchen
 * ticket is certain, as the server gets there after it has looked for the first send.
 */
export function isClearRefusal(error: unknown, isRepeat: boolean): boolean {
  const { _server_messages, exception, message } = (error ?? {}) as Record<string, unknown>;
  if (/Failed to create kitchen order ticket|KOT Creation Failed/i.test([_server_messages, exception, message].join(' '))) {
    return true;
  }
  const status = (error as { httpStatus?: unknown } | null)?.httpStatus;
  return !isRepeat && typeof status === 'number' && status >= 400 && status < 500 && status !== 408;
}

const LOOK_FIRST_AFTER_MS = 4 * 60_000;

/**
 * How an unclear send is settled, as the captain app does it. The server keeps the request_id for a day in
 * its cache, which can be emptied.
 * - `repeat`: send the same request again
 * - `look`: look for it in Orders first
 * - `stop`: do not send it again
 */
export function pendingSendStep(pending: { user: string; at: number }, user?: string, now = Date.now()) {
  const age = now - pending.at;
  if (pending.user !== user || age < -60_000 || isExpired(pending, now)) return 'stop' as const;
  return age <= LOOK_FIRST_AFTER_MS ? ('repeat' as const) : ('look' as const);
}
