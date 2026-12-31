import { parseFrappeError } from '@ury/core';
import { syncOrder, type SyncOrderRequest, type SyncOrderResponse } from './order-api';
import { isClearRefusal, type PendingSend } from './pending-send';
import { usePOSStore } from '../store/pos-store';

export type SendResult =
  | { kind: 'saved'; reply: SyncOrderResponse }
  /** Nothing was saved. `error` is missing when the server answered `Failure`. */
  | { kind: 'refused'; error?: unknown }
  | { kind: 'unclear' };

/** What the register held when the order was sent. */
const CART_FIELDS = [
  'activeOrders', 'selectedTable', 'selectedRoom', 'selectedOrderType', 'originalOrderType', 'selectedCustomer',
  'selectedAggregator', 'noOfPax', 'orderComment', 'isUpdatingOrder', 'orderId', 'lastModifiedTime',
  'savedQtyByItem', 'tableOrder',
] as const;

export const cartSnapshot = (): Record<string, unknown> => {
  const state = usePOSStore.getState() as unknown as Record<string, unknown>;
  return { ...Object.fromEntries(CART_FIELDS.map((field) => [field, state[field]])), customerSource: 'manual' };
};

/** Whether the register still shows the dishes of this request. */
export const holdsDishes = (request: SyncOrderRequest): boolean => {
  const lines = usePOSStore.getState().activeOrders ?? [];
  return (
    lines.length === request.items.length &&
    lines.every((line, index) => line.id === request.items[index].item && line.quantity === request.items[index].qty)
  );
};

const setPending = (pending: PendingSend | null) => usePOSStore.getState().setPendingSend(pending);

/** As the captain app: the server waits up to 15 s for its lock, so this must stay well above that. */
const ANSWER_LIMIT_MS = 45_000;

/** Rejects when the server has not answered in time. The request goes on; what it answers later is ignored. */
const inTime = <T,>(work: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No answer to the order')), ANSWER_LIMIT_MS);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/**
 * Sends an order, for the first time or again, and keeps it until the answer is clear. While it is kept
 * the register sends nothing else.
 */
export async function sendOrder(pending: PendingSend, isRepeat: boolean): Promise<SendResult> {
  if (!isRepeat) setPending(pending);
  const unclear = (error?: unknown): SendResult => {
    // Only the server's words: a dropped connection has none worth showing.
    const detail = (error as { _server_messages?: unknown } | undefined)?._server_messages ? parseFrappeError(error, '') : '';
    setPending({ ...pending, unclear: true, detail });
    return { kind: 'unclear' };
  };
  try {
    const result = await inTime(syncOrder(pending.request));
    const reply = result?.message;
    if (reply && typeof reply === 'object' && 'status' in reply && reply.status === 'Failure') {
      setPending(null);
      return { kind: 'refused' };
    }
    if (!(reply as { name?: string } | undefined)?.name) return unclear();
    setPending(null);
    return { kind: 'saved', reply: reply as SyncOrderResponse };
  } catch (error) {
    if (!isClearRefusal(error, isRepeat)) {
      console.error('No clear answer to a sent order:', error);
      return unclear(error);
    }
    setPending(null);
    return { kind: 'refused', error };
  }
}
