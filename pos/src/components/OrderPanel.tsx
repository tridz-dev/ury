import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, MessageSquare, Minus, Plus, ShoppingBag, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { usePOSStore } from '../store/pos-store';
import { accentBarClass, cn } from '@ury/ui';
import {
  call,
  createSendGuard,
  formatCurrency,
  itemsNotSentToKitchen,
  parseFrappeError,
} from '@ury/core';
import { CustomerSelect } from './CustomerSelect';
import ProductDialog from './ProductDialog';
import OrderTypeSelect from './OrderTypeSelect';
import CommentDialog from './CommentDialog';
import { Button, Badge } from '@ury/ui';
import { getOrderKotStatus, type KotItemState } from '../lib/kot-status-api';
import { Spinner } from '@ury/ui';
import type { POSInvoice, SyncOrderRequest, SyncOrderResponse } from '../lib/order-api';
import { cartSnapshot, sendOrder } from '../lib/send-order';
import SavedBillButton from './SavedBillButton';
import { paymentPath, type PaymentRouteState } from '../lib/payment-route';
import { useCompact } from '../lib/register-display';
import { mayTakePayment } from '../lib/may-take-payment';
import { useOpenOrderTap, watchTurn } from '../lib/register-turn';
import { isReloadRefusal } from '../lib/order-reload';
import { parseServiceModeRefusal, type ServiceModeRefusal } from '../lib/service-mode-refusal';
import ServiceModeRefusalDialog from './ServiceModeRefusalDialog';
import { useRootStore } from '../store/root-store';
import type { RootState } from '../store/root-store';
import { showToast } from '@ury/ui';
import { DINE_IN, orderTypeLabel } from '../data/order-types';
import { t } from '../i18n';
import { useTillAlerts } from '../store/till-alerts';
import { useCartAvailability, cartQtyForItem, remainingHeadroom } from '../lib/cart-capacity';

const KOT_BADGE: Record<KotItemState, { label: string; variant: 'cancelled' | 'warning' | 'info' | 'success' }> = {
  QUEUED: { label: 'order.kot_sent', variant: 'cancelled' },
  IN_PREPARATION: { label: 'order.kot_preparing', variant: 'warning' },
  READY: { label: 'order.kot_ready', variant: 'info' },
  SERVED: { label: 'order.kot_served', variant: 'success' },
};

/**
 * What the cashier asked for when saving: only send it, send it and pay at once,
 * or send it and pay later (the empty cart then offers the bill).
 */
type SaveIntent = 'send' | 'pay' | 'later';

interface OrderPanelProps {
  /** Under 1024px the panel is a drawer: whether it is open. Ignored above. */
  open?: boolean;
  /** Closes the drawer. */
  onClose?: () => void;
  /** The order just saved for later, whose bill the empty cart offers. */
  savedBill?: string | null;
  /** An order was saved for later, or (null) the next one has started. */
  onSavedBill?: (bill: string | null) => void;
}

// Made once: the same element again is not drawn again, and the cart redraws with every dish.
const NOTE_ICON = <MessageSquare className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" aria-hidden />;
const OPTIONS_ICON = <SlidersHorizontal className="h-4 w-4 text-muted-foreground" aria-hidden />;
const REMOVE_ICON = <Trash2 className="h-4 w-4 text-muted-foreground" aria-hidden />;
const ADD_NOTE_ICON = <MessageSquare className="h-4 w-4" aria-hidden />;
const CLEAR_ICON = <Trash2 className="h-4 w-4" aria-hidden />;

const OrderPanel = ({ open = false, onClose, savedBill, onSavedBill }: OrderPanelProps) => {
  const { 
    activeOrders, 
    removeFromOrder, 
    updateQuantity, 
    savedQtyByItem,
    clearOrder, 
    setSelectedItem,
    orderLoading,
    isOrderInteractionDisabled,
    isUpdatingOrder,
    originalOrderType,
    posProfile,
    selectedOrderType,
    selectedTable,
    selectedRoom,
    selectedCustomer,
    selectedAggregator,
    resetOrderState,
    paymentModes,
    orderId,
    orderComment,
    setOrderComment,
    noOfPax,
    setNoOfPax,
    lastModifiedTime,
    cartError,
    clearCartError,
    restoreCart,
    restoreOrderForEdit
  } = usePOSStore();
  const navigate = useNavigate();
  const user = useRootStore((state: RootState) => state.user);
  const [editingItem, setEditingItem] = useState<typeof activeOrders[0] | null>(null);
  const [sending, setSending] = useState<SaveIntent | null>(null);
  const isSubmitting = sending !== null;
  const panel = useRef<HTMLElement>(null);
  /** Not on another page, and not a closed drawer. */
  const isShown = () => panel.current !== null && getComputedStyle(panel.current).display !== 'none';
  const startTap = useOpenOrderTap();
  // Taken synchronously at the top of the send handler; `isSubmitting` lags a fast second tap.
  const [sendGuard] = useState(createSendGuard);
  const [showCommentDialog, setShowCommentDialog] = useState(false);
  // A service-mode refusal from sync_order and the order to resend on override.
  const [modeRefusal, setModeRefusal] = useState<ServiceModeRefusal | null>(null);
  const [refusedOrder, setRefusedOrder] = useState<{ order: SyncOrderRequest; intent: SaveIntent } | null>(null);
  // Why the last send saved nothing; said in the panel, where the cashier is looking.
  const [saveError, setSaveError] = useState<string | null>(null);
  // The saved order the server would not overwrite, until it is read again.
  const [staleOrder, setStaleOrder] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  // The lines a "Clear cart" removed, and the order they belonged to.
  const [cleared, setCleared] = useState<{ lines: typeof activeOrders; context: string } | null>(null);
  const compact = useCompact();
  const context = `${orderId}|${selectedTable}|${selectedOrderType}`;
  const closeRef = useRef<HTMLButtonElement>(null);

  // One line is open for changes at a time: the one touched last, from the menu or here.
  const [openLine, setOpenLine] = useState<string | null>(null);
  const quantities = useRef(new Map(activeOrders.map((line) => [line.uniqueId, line.quantity])));
  const openLineRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = quantities.current;
    quantities.current = new Map(activeOrders.map((line) => [line.uniqueId, line.quantity]));
    const touched = activeOrders.filter((line) => before.get(line.uniqueId) !== line.quantity);
    // Several at once is an order being loaded, not a tap.
    if (touched.length === 1) setOpenLine(touched[0].uniqueId ?? null);
    else if (touched.length > 1) setOpenLine(null);
  }, [activeOrders]);
  useEffect(() => {
    openLineRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [openLine, activeOrders]);

  useEffect(() => {
    if (activeOrders.length === 0) {
      setSaveError(null);
      return;
    }
    setCleared(null);
    onSavedBill?.(null);
  }, [activeOrders.length, onSavedBill]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      // A dialog opened from the panel takes Escape first.
      if (event.key === 'Escape' && !document.querySelector('[role="dialog"]')) onClose?.();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // B04: real-time cart capacity headroom, keyed by item_code. Display-only
  // (see cart-capacity.ts docstring) -- sync_order remains the sole
  // transactional authority against oversell.
  const { availabilityByItem } = useCartAvailability({
    itemCodes: activeOrders.map((item) => item.item),
    branch: posProfile?.branch,
    company: posProfile?.company,
  });

  // Read-only kitchen state per item_code for a running (saved) order.
  // The POS Profile can hide it (custom_disable_cart_kot_status); then nothing is fetched or polled.
  const showKotStatus = !posProfile?.custom_disable_cart_kot_status;
  const [kotState, setKotState] = useState<Record<string, KotItemState>>({});
  useEffect(() => {
    if (!orderId || !showKotStatus) {
      setKotState({});
      return;
    }
    let cancelled = false;
    const load = () =>
      getOrderKotStatus(orderId)
        .then((r) => !cancelled && setKotState(r.items))
        .catch(() => {});
    load();
    const timer = setInterval(load, 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [orderId, lastModifiedTime, showKotStatus]);

  const calculateItemTotal = (item: typeof activeOrders[0]) => {
    const basePrice = item.selectedVariant?.price || item.price;
    const addonsTotal = item.selectedAddons?.reduce((sum, addon) => sum + addon.price, 0) || 0;
    return (basePrice + addonsTotal) * item.quantity;
  };

  const total = activeOrders.reduce(
    (sum, item) => sum + calculateItemTotal(item),
    0
  );

  const handleEdit = (item: typeof activeOrders[0]) => {
    const menuItem = {
      ...item,
      variants: item.variants,
      addons: item.addons,
    };
    setSelectedItem(menuItem);
    setEditingItem(item);
  };

  const handleCommentSave = (comment: string) => {
    setOrderComment(comment);
  };

  /** Both save paths end here. */
  const afterSave = (
    reply: SyncOrderResponse | undefined,
    order: SyncOrderRequest,
    intent: SaveIntent,
    sameOrder: () => boolean,
  ) => {
    const saved = reply as POSInvoice | undefined;
    const bill = saved?.name;
    // Reset all states after successful order submission
    const stayed = sameOrder() && panel.current !== null;
    // Not the order that was opened in the meantime.
    if (sameOrder()) resetOrderState();
    setStaleOrder(null);
    onClose?.();
    const notSent = itemsNotSentToKitchen(saved);
    // Kept for the bell on every way out: the payment page's own notice goes when the cashier leaves it.
    const warning = notSent.length ? t('success.not_sent_to_kitchen', { items: notSent.join(', ') }) : null;
    if (warning) useTillAlerts.getState().add(warning);
    if (intent === 'pay' && bill && stayed) {
      // The payment page names the dishes no kitchen received.
      navigate(paymentPath(bill), {
        state: { from: '/register', notSentToKitchen: notSent } satisfies PaymentRouteState,
      });
      return;
    }
    if (warning) showToast.warning(warning, { autoClose: false });
    if (intent === 'later' && bill && stayed) {
      onSavedBill?.(bill);
    } else if (!notSent.length) {
      const sent = order.table ? t('success.sent_for_table', { table: order.table }) : t('success.order_created');
      showToast.success(order.invoice ? t('success.order_updated') : sent);
    }
  };

  const handleSubmit = async (intent: SaveIntent) => {
    const { pendingSend, orderLoading: loading } = usePOSStore.getState();
    if (pendingSend || loading || !sendGuard.tryAcquire()) return;
    let orderData: SyncOrderRequest | null = null;
    try {
      if (!posProfile) {
        throw new Error(t('errors.pos_profile_not_found'));
      }

      if (!user?.name) {
        throw new Error(t('errors.user_not_logged_in'));
      }

      // Validate customer/aggregator details
      if (selectedOrderType === 'Aggregators') {
        if (!selectedAggregator?.customer) {
          showToast.error(t('errors.select_aggregator'));
          return;
        }
      } else if (!selectedCustomer?.name) {
        showToast.error(t('errors.select_customer'));
        return;
      }

      // Validate table selection for dine-in orders
      if (selectedOrderType === DINE_IN && !selectedTable) {
        showToast.error(t('errors.select_table', { order_type: orderTypeLabel(DINE_IN) }));
        return;
      }

      setSending(intent);
      setSaveError(null);
      setStaleOrder(null);
      
      const leftDineIn = isUpdatingOrder && selectedOrderType !== 'Dine In' && selectedOrderType !== originalOrderType;
      orderData = {
        items: activeOrders.map(item => ({
          item: item.id,
          item_name: item.name,
          rate: item.selectedVariant?.price || item.price,
          qty: item.quantity,
          comment: item.comment || undefined,
          // Stable line identity — without it the server cannot tell a
          // quantity change on an existing line from a remove + re-add, and
          // a 1 -> 2 bump cancels the original KOT and re-fires a full one
          // instead of raising a +1 delta (B02b).
          reservation_line_key: item.reservationLineKey || item.uniqueId,
        })),
        no_of_pax: noOfPax,
        pos_profile: posProfile.name,
        order_type: selectedOrderType,
        // An edited invoice whose type changed to a non-Dine In type is sent without its table so the server releases it.
        table: (leftDineIn ? null : selectedTable) || undefined,
        room: (leftDineIn ? null : selectedRoom) || undefined,
        customer: selectedOrderType === 'Aggregators' ? selectedAggregator?.customer : selectedCustomer?.id,
        aggregator_id: selectedOrderType === 'Aggregators' ? selectedAggregator?.customer : undefined,
        cashier: posProfile.cashier,
        owner: posProfile.owner,
        mode_of_payment: paymentModes[0],
        last_invoice: isUpdatingOrder ? orderId : null,
        last_modified_time: isUpdatingOrder ? (lastModifiedTime || undefined) : undefined,
        invoice: isUpdatingOrder ? orderId : null,
        waiter: user.name,
        comments: orderComment || undefined
      };

      const sameOrder = watchTurn();
      const result = await send({ ...orderData, request_id: newRequestId(orderData) }, intent);
      if (result.kind === 'saved') {
        afterSave(result.reply, orderData, intent, sameOrder);
        return;
      }
      // The notice above the page has it.
      if (result.kind === 'held') return;
      const { error } = result;
      // sync_order answers { status: 'Failure' } when the write is rejected (stale last_modified_time, table
      // already occupied, or the invoice was already billed by another user).
      if (!error) {
        // The panel itself says an edited order has to be reloaded.
        if (isUpdatingOrder) setStaleOrder(orderId);
        else setSaveError(t('errors.order_sync_failed'));
        return;
      }
      const refusal = parseServiceModeRefusal(error);
      if (refusal) {
        setRefusedOrder({ order: orderData, intent });
        setModeRefusal(refusal);
        return;
      }
      console.error('Failed to sync order:', error);
      if (isUpdatingOrder && isReloadRefusal(error)) {
        setStaleOrder(orderId);
        return;
      }
      setSaveError(parseFrappeError(error, t('errors.failed_process_order')));
    } catch (error) {
      console.error('Failed to sync order:', error);
      setSaveError(parseFrappeError(error, t('errors.failed_process_order')));
    } finally {
      sendGuard.release();
      setSending(null);
    }
  };

  /** Each new send gets its own id; only the notice for an unclear send repeats one. */
  const newRequestId = (order: SyncOrderRequest) => {
    const id = sendGuard.requestIdFor(order);
    sendGuard.settle();
    return id;
  };

  const send = (request: SyncOrderRequest, intent: SaveIntent) =>
    sendOrder({ request, intent, user: user?.name ?? '', at: Date.now(), unclear: false, cart: cartSnapshot() }, false, isShown);

  const closeModeRefusal = () => {
    setModeRefusal(null);
    setRefusedOrder(null);
  };

  // Resend the refused order with the override reason; the server checks the
  // role again and logs the reason on the POS Invoice.
  const handleModeOverride = async (reason: string) => {
    if (!refusedOrder || usePOSStore.getState().pendingSend) return;
    const overrideData = { ...refusedOrder.order, mode_override_reason: reason };
    const sameOrder = watchTurn();
    const result = await send({ ...overrideData, request_id: newRequestId(overrideData) }, refusedOrder.intent);
    if (result.kind === 'refused') {
      throw new Error(
        result.error ? parseFrappeError(result.error, t('service_mode_refusal.override_failed')) : t('errors.order_sync_failed'),
      );
    }
    closeModeRefusal();
    if (result.kind === 'saved') afterSave(result.reply, refusedOrder.order, refusedOrder.intent, sameOrder);
  };

  /** Reads the saved order again and drops the changes made here. */
  const handleReload = async () => {
    if (!orderId) return;
    const goOn = startTap();
    setReloading(true);
    try {
      const res = (await call.get('frappe.client.get', { doctype: 'POS Invoice', name: orderId })) as {
        message: POSInvoice;
      };
      if (!goOn()) return;
      restoreOrderForEdit(res.message);
      setStaleOrder(null);
    } catch (error) {
      showToast.error(parseFrappeError(error, t('errors.failed_edit_order')));
    } finally {
      setReloading(false);
    }
  };

  const MIN_PAX = 1;
  const MAX_PAX = 50;

  const handlePaxDecrement = () => {
    setNoOfPax(Math.max(MIN_PAX, noOfPax - 1));
  };

  const handlePaxIncrement = () => {
    setNoOfPax(Math.min(MAX_PAX, noOfPax + 1));
  };

  const EmptyCartUI = () => (
    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center p-6 text-center">
      <span aria-hidden className="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-muted text-text-tertiary">
        <ShoppingBag className="h-6 w-6" />
      </span>
      <h3 className="text-base font-semibold text-foreground">{t('cart.empty_title')}</h3>
      <p className="mt-1 max-w-xs text-sm text-muted-foreground">{t('cart.empty_hint')}</p>
      {savedBill && <SavedBillButton bill={savedBill} className="mt-6" />}
      {cleared?.context === context && (
        <Button variant="outline" size="touch" className="mt-6" onClick={() => restoreCart(cleared.lines)}>
          <span role="status">{t('cart.cleared')}</span>
          <span className="text-primary">{t('common.undo')}</span>
        </Button>
      )}
    </div>
  );

  const LoadingOrderUI = () => (
    <div className="h-96">
      <Spinner message={t('cart.loading_order')} />
    </div>
  );

  const isInteractionDisabled = isOrderInteractionDisabled() || isSubmitting || reloading;

  // Aggregator orders are settled elsewhere, and only billing roles take money.
  const canPay = selectedOrderType !== 'Aggregators' && mayTakePayment(user, posProfile ?? undefined);
  const dineIn = selectedOrderType === DINE_IN;

  // Saving again would only be refused again, so reloading is the one thing on offer.
  const stale = staleOrder !== null && staleOrder === orderId;
  const itemCount = Math.round(activeOrders.reduce((sum, item) => sum + item.quantity, 0) * 1000) / 1000;

  const reloadNotice = (
    <div role="alert">
      <p className="rounded-md border border-warning-tint-border bg-warning-tint px-3 py-2 text-sm text-foreground">
        {t('cart.reload_needed')}
      </p>
      <Button size="xl" className="mt-2 w-full" onClick={handleReload} disabled={reloading}>
        {reloading && <Loader2 className="w-4 h-4 animate-spin" />}
        {t('cart.reload_order')}
      </Button>
    </div>
  );

  const sendLabel = isUpdatingOrder ? t('cart.update_order') : t('cart.send_to_kitchen');
  const buttons: Array<{ intent: SaveIntent; label: string }> = !canPay
    ? [{ intent: 'send', label: sendLabel }]
    : dineIn
      ? [{ intent: 'send', label: sendLabel }, { intent: 'pay', label: t('cart.save_and_pay') }]
      : [{ intent: 'pay', label: t('cart.save_and_pay') }, { intent: 'later', label: t('cart.save_pay_later') }];

  return (
    <aside
      ref={panel}
      aria-label={t('cart.view_order')}
      className={cn(
        'min-h-0 flex-col border-s border-hair2 bg-card lg:static lg:z-auto lg:flex lg:w-order-panel lg:flex-shrink-0 lg:shadow-none',
        open ? 'absolute inset-y-0 end-0 z-30 flex w-full max-w-md shadow-xl' : 'hidden',
      )}
    >
      <div className="flex h-12 flex-shrink-0 items-center justify-between ps-4 pe-1 lg:hidden">
        <h2 className="text-base font-semibold">{t('cart.view_order')}</h2>
        <Button ref={closeRef} variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close')}>
          <X className="w-5 h-5" />
        </Button>
      </div>
      <div className="grid flex-shrink-0 grid-cols-2 gap-2 border-b border-hair px-4 pb-1 pt-2 shadow-sm max-lg:pt-0">
        <OrderTypeSelect disabled={isInteractionDisabled} />
        {dineIn && (
          <div className="flex h-11 items-center justify-between rounded-md border border-hair2">
            <Button
              onClick={handlePaxDecrement}
              variant="ghost"
              size="icon"
              aria-label={`${t('cart.one_less')}: ${t('cart.pax')}`}
              disabled={isInteractionDisabled || noOfPax <= MIN_PAX}
            >
              <Minus className="h-4 w-4" />
            </Button>
            <span className="flex min-w-0 items-center gap-1.5 text-center text-sm leading-tight">
              <span className="text-muted-foreground">{t('cart.pax')}</span>
              <span className="font-semibold tabular-nums">{noOfPax}</span>
            </span>
            <Button
              onClick={handlePaxIncrement}
              variant="ghost"
              size="icon"
              aria-label={`${t('cart.one_more')}: ${t('cart.pax')}`}
              disabled={isInteractionDisabled || noOfPax >= MAX_PAX}
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        )}
        <div className="col-span-2">
          <CustomerSelect disabled={isInteractionDisabled} />
        </div>
      </div>

      {cartError && (
        <div role="alert" className="flex items-center gap-2 border-b border-destructive-tint-border bg-destructive-tint ps-4 text-sm text-destructive">
          <span className="flex-1 py-2">{cartError}</span>
          <Button variant="ghost" size="icon" onClick={clearCartError} aria-label={t('common.dismiss')}>
            <X className="w-4 h-4" />
          </Button>
        </div>
      )}
      {orderLoading ? (
        <LoadingOrderUI />
      ) : activeOrders.length === 0 ? (
        <>
          <EmptyCartUI />
          {stale && <div className="flex-shrink-0 border-t border-border p-4">{reloadNotice}</div>}
        </>
      ) : (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto">
            {activeOrders.map((item) => {
              const headroom = remainingHeadroom(
                availabilityByItem[item.item],
                cartQtyForItem(activeOrders, item.item),
                isUpdatingOrder ? savedQtyByItem[item.item] : 0,
              );
              const atCapacity = headroom !== undefined && headroom <= 0;
              const isOpen = openLine === item.uniqueId;
              const options = [item.selectedVariant?.name, ...(item.selectedAddons ?? []).map((addon) => addon.name)]
                .filter(Boolean)
                .join(', ');
              const kot = orderId && showKotStatus && !item.unsent ? kotState[item.item] : undefined;
              return (
                <div
                  key={item.uniqueId}
                  ref={isOpen ? openLineRef : undefined}
                  data-testid="cart-line"
                  className={cn(
                    'border-b border-hair',
                    isOpen && cn(accentBarClass, 'bg-rail'),
                    isInteractionDisabled && 'opacity-50',
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    className={cn(
                      'flex w-full touch-manipulation items-start gap-3 px-4 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                      compact ? 'min-h-11 py-2' : 'min-h-12 py-3',
                    )}
                    onClick={() => setOpenLine(isOpen ? null : item.uniqueId ?? null)}
                    disabled={isInteractionDisabled}
                  >
                    <span className="flex h-6 min-w-6 flex-shrink-0 items-center justify-center rounded-md bg-muted px-1 text-13 font-semibold tabular-nums text-foreground">
                      {item.quantity}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span dir="auto" className="block break-words text-start text-sm font-semibold leading-6 text-foreground rtl:text-right">{item.name}</span>
                      {options && <span className="block text-13 text-muted-foreground">{options}</span>}
                      {item.comment && (
                        <span className="flex items-start gap-1.5 text-13 text-muted-foreground">
                          {NOTE_ICON}
                          <span className="min-w-0 break-words">{item.comment}</span>
                        </span>
                      )}
                      {kot && (
                        <Badge size="sm" variant={KOT_BADGE[kot].variant} className="mt-1" data-testid="kot-status-badge">
                          {t(KOT_BADGE[kot].label)}
                        </Badge>
                      )}
                    </span>
                    <span className="flex-shrink-0 text-end tabular-nums">
                      <span className="block text-sm font-semibold leading-6 text-foreground">
                        {formatCurrency(calculateItemTotal(item))}
                      </span>
                      {/* What one costs, where the line holds more or less than one. */}
                      {item.quantity !== 1 && (
                        <span className="block text-xs text-text-tertiary">
                          {t('cart.each', { price: formatCurrency(calculateItemTotal(item) / item.quantity) })}
                        </span>
                      )}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="flex gap-2 px-4 pb-3">
                      <div className="flex h-11 items-center rounded-md border border-hair2 bg-card shadow-sm">
                        <Button
                          onClick={() => {
                            const newQuantity = Math.max(0, Math.round((item.quantity - 1) * 1000) / 1000);
                            if (newQuantity <= 0) {
                              removeFromOrder(item.uniqueId!);
                            } else {
                              updateQuantity(item.uniqueId!, newQuantity);
                            }
                          }}
                          variant="ghost"
                          size="icon"
                          aria-label={`${t('cart.one_less')}: ${item.name}`}
                          disabled={isInteractionDisabled}
                        >
                          <Minus className="h-4 w-4" />
                        </Button>
                        <span className="min-w-10 text-center text-base font-semibold tabular-nums" aria-live="polite">
                          {item.quantity}
                        </span>
                        <Button
                          onClick={() => updateQuantity(item.uniqueId!, Math.round((item.quantity + 1) * 1000) / 1000)}
                          variant="ghost"
                          size="icon"
                          aria-label={`${t('cart.one_more')}: ${item.name}`}
                          disabled={isInteractionDisabled || atCapacity}
                          title={atCapacity ? t('cart.insufficient_capacity') : undefined}
                        >
                          <Plus className="h-4 w-4" />
                        </Button>
                      </div>
                      <Button
                        onClick={() => handleEdit(item)}
                        variant="chrome"
                        size="touch"
                        className="min-w-0 flex-1 px-1"
                        aria-label={`${t('cart.options')}: ${item.name}`}
                        disabled={isInteractionDisabled}
                      >
                        {OPTIONS_ICON}
                        {t('cart.options')}
                      </Button>
                      <Button
                        onClick={() => removeFromOrder(item.uniqueId!)}
                        variant="chrome"
                        size="touch"
                        className="min-w-0 flex-1 px-1"
                        aria-label={`${t('common.remove')}: ${item.name}`}
                        disabled={isInteractionDisabled}
                      >
                        {REMOVE_ICON}
                        {t('common.remove')}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
            <div className="flex flex-wrap justify-between px-1 py-1">
              <Button
                onClick={() => setShowCommentDialog(true)}
                variant="ghost"
                size="touch"
                className="px-2 text-muted-foreground"
                disabled={isInteractionDisabled}
              >
                {ADD_NOTE_ICON}
                {orderComment ? t('cart.edit_comment') : t('cart.add_comment')}
              </Button>
              <Button
                onClick={() => {
                  setCleared({ lines: activeOrders, context });
                  clearOrder();
                }}
                variant="ghost"
                size="touch"
                className="ms-auto px-2 text-muted-foreground"
                disabled={isInteractionDisabled}
              >
                {CLEAR_ICON}
                {t('cart.clear_cart')}
              </Button>
            </div>
          </div>

          <div className="flex-shrink-0 border-t border-hair2 bg-rail px-4 pb-4 pt-3">
            {orderComment && (
              <p className="mb-3 flex items-start gap-2 rounded-md border border-hair bg-card px-3 py-2 text-13 text-muted-foreground">
                {NOTE_ICON}
                <span className="line-clamp-2 min-w-0 break-words">{orderComment}</span>
              </p>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="leading-tight">
                <span className="block text-base font-semibold text-foreground">{t('cart.total')}</span>
                <span className="block text-13 text-muted-foreground">
                  {t(itemCount === 1 ? 'common.item_count_one' : 'common.item_count_other', { count: itemCount })}
                </span>
              </span>
              <span className="text-28 font-bold tabular-nums">{formatCurrency(total)}</span>
            </div>
            {saveError && !stale && (
              <p role="alert" className="mt-3 rounded-md border border-destructive-tint-border bg-destructive-tint px-3 py-2 text-sm text-foreground">
                {saveError}
              </p>
            )}
            {stale ? (
              <div className="mt-3">{reloadNotice}</div>
            ) : (
              // The main action comes first and sits at the end edge, under the total.
              <div className="mt-3 flex flex-row-reverse gap-2">
                {buttons.map(({ intent, label }, index) => (
                  <Button
                    key={intent}
                    onClick={() => handleSubmit(intent)}
                    variant={index === 0 ? 'default' : 'chrome'}
                    size={index === 0 ? 'xl' : 'touch'}
                    className={cn(
                      'h-14 min-w-0 whitespace-normal px-2 leading-tight',
                      index === 0 ? 'flex-[3]' : 'flex-[2]',
                    )}
                    title={buttons.length > 1 ? t('cart.both_send_kitchen') : undefined}
                    disabled={isInteractionDisabled}
                  >
                    {sending === intent ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        {isUpdatingOrder ? t('cart.updating_order') : t('cart.processing_order')}
                      </>
                    ) : (
                      label
                    )}
                  </Button>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {editingItem && (
        <ProductDialog
          onClose={() => {
            setEditingItem(null);
            setSelectedItem(null);
          }}
          editMode
          initialVariant={editingItem.selectedVariant}
          initialAddons={editingItem.selectedAddons}
          initialQuantity={editingItem.quantity}
          itemToReplace={editingItem}
        />
      )}

      <ServiceModeRefusalDialog
        refusal={modeRefusal}
        onOverride={handleModeOverride}
        onClose={closeModeRefusal}
      />
      <CommentDialog
        isOpen={showCommentDialog}
        onClose={() => setShowCommentDialog(false)}
        onSave={handleCommentSave}
        initialComment={orderComment}
      />
    </aside>
  );
};

export default OrderPanel; 