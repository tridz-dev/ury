import { parseFrappeError } from '@ury/core';
import { t } from '../i18n';
import { syncOrder, type SyncOrderResponse } from './order-api';
import { isClearRefusal, type PendingSend } from './pending-send';
import { takeTurn } from './register-turn';
import { SEND_LIMIT_MS, withTimeLimit } from './time-limit';
import { usePOSStore, type OrderItem } from '../store/pos-store';

export type SendResult =
  | { kind: 'saved'; reply: SyncOrderResponse }
  /** Nothing was saved. `error` is missing when the server answered `Failure`. */
  | { kind: 'refused'; error?: unknown }
  /** The notice above the page has it: no clear answer, or refused while the register was away or on another order. */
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

/** All the cashier entered in a line. Not the price: the menu sets that again. */
const lineKey = (line: OrderItem) =>
  JSON.stringify([
    line.id,
    line.quantity,
    line.comment ?? '',
    line.selectedVariant?.id ?? null,
    (line.selectedAddons ?? []).map((addon) => addon.id),
  ]);

const orderKey = (cart: Record<string, unknown>) => {
  const { selectedCustomer, selectedAggregator, activeOrders, ...rest } = cart as Partial<
    ReturnType<typeof usePOSStore.getState>
  >;
  return JSON.stringify([
    (activeOrders ?? []).map(lineKey),
    selectedCustomer?.id ?? null,
    selectedAggregator?.customer ?? null,
    rest.orderComment || '',
    rest.noOfPax ?? null,
    rest.selectedOrderType ?? null,
    rest.selectedTable ?? null,
    rest.selectedRoom ?? null,
    rest.orderId ?? null,
    rest.lastModifiedTime ?? null,
  ]);
};

/** Whether the register still shows this order just as it was sent, and is not about to load another. */
export const holdsDishes = ({ cart }: PendingSend): boolean => {
  const state = usePOSStore.getState();
  return !state.orderLoading && orderKey(state as unknown as Record<string, unknown>) === orderKey(cart);
};

/** Puts the order back in the register as it was sent, with the menu that belongs to it. */
export const putBack = ({ cart }: PendingSend) => {
  takeTurn();
  usePOSStore.setState({ ...cart, orderLoading: false });
  const { selectedOrderType, selectedAggregator, fetchAggregatorMenu, fetchMenuItems } = usePOSStore.getState();
  if (selectedOrderType === 'Aggregators' && selectedAggregator) void fetchAggregatorMenu(selectedAggregator.customer);
  else void fetchMenuItems();
};

/**
 * Keeps a refused order in the notice, with the reason, because the register is not on screen or shows something else by now.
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
 * the register sends nothing else. `isShown` says whether the page it was sent from is still on screen: only
 * then can the cashier see there why it was refused.
 */
export async function sendOrder(
  pending: PendingSend,
  isRepeat: boolean,
  isShown: () => boolean = () => true,
): Promise<SendResult> {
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
    if (!isRepeat && !dropped() && !(isShown() && holdsDishes(pending))) {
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
