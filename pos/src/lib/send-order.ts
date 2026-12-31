import { parseFrappeError } from '@ury/core';
import { t } from '../i18n';
import { syncOrder, type SyncOrderResponse } from './order-api';
import { isClearRefusal, type PendingSend } from './pending-send';
import { SEND_LIMIT_MS, withTimeLimit } from './time-limit';
import { usePOSStore, type OrderItem } from '../store/pos-store';

export type SendResult =
  | { kind: 'saved'; reply: SyncOrderResponse }
  /** Nothing was saved. `error` is missing when the server answered `Failure`. */
  | { kind: 'refused'; error?: unknown }
  /** The notice above the page has it: no clear answer, or refused after the register moved on. */
  | { kind: 'held' };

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

/** Whether the register still shows this order as it was sent, and is not about to load another. */
export const holdsDishes = ({ cart }: PendingSend): boolean => {
  const state = usePOSStore.getState();
  const lines = state.activeOrders ?? [];
  const sent = (cart.activeOrders as OrderItem[] | undefined) ?? [];
  return (
    !state.orderLoading &&
    state.selectedTable === cart.selectedTable &&
    state.orderId === cart.orderId &&
    lines.length === sent.length &&
    lines.every((line, index) => line.id === sent[index].id && line.quantity === sent[index].quantity)
  );
};

/** Puts the order back in the register as it was sent, with the menu that belongs to it. */
export const putBack = ({ cart }: PendingSend) => {
  usePOSStore.setState(cart);
  const { selectedOrderType, selectedAggregator, fetchAggregatorMenu, fetchMenuItems } = usePOSStore.getState();
  if (selectedOrderType === 'Aggregators' && selectedAggregator) void fetchAggregatorMenu(selectedAggregator.customer);
  else void fetchMenuItems();
};

/**
 * Keeps a refused order in the notice, with the reason, because the register shows something else by now.
 * The register stays locked until the cashier has put the dishes back or dropped them, so what it shows
 * has no changes to lose.
 */
export const holdRefused = (pending: PendingSend, error?: unknown) =>
  usePOSStore.getState().setPendingSend({
    ...pending,
    unclear: true,
    refused: true,
    detail: error ? parseFrappeError(error, '') : t('errors.order_sync_failed'),
  });

/**
 * Sends an order, for the first time or again, and keeps it until the answer is clear. While it is kept
 * the register sends nothing else.
 */
export async function sendOrder(pending: PendingSend, isRepeat: boolean): Promise<SendResult> {
  const { setPendingSend } = usePOSStore.getState();
  if (!isRepeat) setPendingSend(pending);
  // A sign-out drops the send while it is on its way: a late answer must not store it again.
  const dropped = () => usePOSStore.getState().pendingSend?.request.request_id !== pending.request.request_id;

  const unclear = (error?: unknown): SendResult => {
    // Only the server's words: a dropped connection has none worth showing.
    const detail = (error as { _server_messages?: unknown } | undefined)?._server_messages ? parseFrappeError(error, '') : '';
    if (!dropped()) setPendingSend({ ...pending, unclear: true, detail });
    return { kind: 'held' };
  };
  const refused = (error?: unknown): SendResult => {
    if (!isRepeat && !dropped() && !holdsDishes(pending)) {
      holdRefused(pending, error);
      return { kind: 'held' };
    }
    setPendingSend(null);
    return { kind: 'refused', error };
  };

  try {
    const result = await withTimeLimit(syncOrder(pending.request), SEND_LIMIT_MS);
    const reply = result?.message;
    if (reply && typeof reply === 'object' && 'status' in reply && reply.status === 'Failure') return refused();
    if (!(reply as { name?: string } | undefined)?.name) return unclear();
    setPendingSend(null);
    return { kind: 'saved', reply: reply as SyncOrderResponse };
  } catch (error) {
    if (isClearRefusal(error, isRepeat)) return refused(error);
    console.error('No clear answer to a sent order:', error);
    return unclear(error);
  }
}
