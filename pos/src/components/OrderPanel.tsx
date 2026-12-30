import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { Trash2, Edit, ShoppingBag, Loader2, MessageSquare, X } from 'lucide-react';
import { usePOSStore } from '../store/pos-store';
import { cn } from '@ury/ui';
import {
  call,
  createSendGuard,
  derivePOSCapabilities,
  formatCurrency,
  isServerAnswer,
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
import { syncOrder, type POSInvoice, type SyncOrderRequest, type SyncOrderResponse } from '../lib/order-api';
import { paymentPath, type PaymentRouteState } from '../lib/payment-route';
import { isReloadRefusal } from '../lib/order-reload';
import { parseServiceModeRefusal, type ServiceModeRefusal } from '../lib/service-mode-refusal';
import ServiceModeRefusalDialog from './ServiceModeRefusalDialog';
import { useRootStore } from '../store/root-store';
import type { RootState } from '../store/root-store';
import { showToast } from '@ury/ui';
import { DINE_IN, orderTypeLabel } from '../data/order-types';
import { t } from '../i18n';
import { useCartAvailability, cartQtyForItem, remainingHeadroom } from '../lib/cart-capacity';

const KOT_BADGE: Record<KotItemState, { label: string; variant: 'cancelled' | 'warning' | 'info' | 'success' }> = {
  QUEUED: { label: 'order.kot_sent', variant: 'cancelled' },
  IN_PREPARATION: { label: 'order.kot_preparing', variant: 'warning' },
  READY: { label: 'order.kot_ready', variant: 'info' },
  SERVED: { label: 'order.kot_served', variant: 'success' },
};

/**
 * What the cashier asked for when saving: only send it, send it and pay at once,
 * or send it and pay later (offered as a way to the bill in the toast).
 */
type SaveIntent = 'send' | 'pay' | 'later';

interface OrderPanelProps {
  /** Under 1024px the panel is a drawer: whether it is open. Ignored above. */
  open?: boolean;
  /** Closes the drawer. */
  onClose?: () => void;
}

const OrderPanel = ({ open = false, onClose }: OrderPanelProps) => {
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
  // Taken synchronously at the top of the send handler; `isSubmitting` lags a fast second tap.
  const [sendGuard] = useState(createSendGuard);
  const [showCommentDialog, setShowCommentDialog] = useState(false);
  // A service-mode refusal from sync_order and the order to resend on override.
  const [modeRefusal, setModeRefusal] = useState<ServiceModeRefusal | null>(null);
  const [refusedOrder, setRefusedOrder] = useState<{ order: SyncOrderRequest; intent: SaveIntent } | null>(null);
  // The saved order the server would not overwrite, until it is read again.
  const [staleOrder, setStaleOrder] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  // The lines a "Clear cart" removed, and the order they belonged to.
  const [cleared, setCleared] = useState<{ lines: typeof activeOrders; context: string } | null>(null);
  const context = `${orderId}|${selectedTable}|${selectedOrderType}`;
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (activeOrders.length > 0) setCleared(null);
  }, [activeOrders.length]);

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

  /** Offers the bill of an order saved without paying. */
  const offerPayment = (bill: string) =>
    toast.success(
      <div className="flex items-center justify-between gap-3">
        <span>{t('cart.order_saved')}</span>
        <Button
          variant="outline"
          className="h-11 flex-shrink-0 text-foreground"
          onClick={() => navigate(paymentPath(bill), { state: { from: '/register' } satisfies PaymentRouteState })}
        >
          {t('cart.pay_now')}
        </Button>
      </div>,
      // Centred, so it does not cover the order types of the next order.
      { toastId: `saved-${bill}`, position: 'top-center', autoClose: 6000, closeOnClick: false },
    );

  /** Both save paths end here. */
  const afterSave = (reply: SyncOrderResponse | undefined, order: SyncOrderRequest, intent: SaveIntent) => {
    const saved = reply as POSInvoice | undefined;
    const bill = saved?.name;
    // Reset all states after successful order submission
    resetOrderState();
    setStaleOrder(null);
    onClose?.();
    const notSent = itemsNotSentToKitchen(saved);
    if (intent === 'pay' && bill) {
      // The payment page names the dishes no kitchen received.
      navigate(paymentPath(bill), {
        state: { from: '/register', notSentToKitchen: notSent } satisfies PaymentRouteState,
      });
      return;
    }
    if (notSent.length) {
      showToast.warning(t('success.not_sent_to_kitchen', { items: notSent.join(', ') }), { autoClose: false });
    }
    if (intent === 'later' && bill) {
      offerPayment(bill);
    } else if (!notSent.length) {
      showToast.success(order.invoice ? t('success.order_updated') : t('success.order_created'));
    }
  };

  const handleSubmit = async (intent: SaveIntent) => {
    if (!sendGuard.tryAcquire()) return;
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

      const result = await syncOrder({ ...orderData, request_id: sendGuard.requestIdFor(orderData) });
      // The server answered (accepted or rejected): the next send is a new request.
      sendGuard.settle();

      // sync_order returns { status: 'Failure' } instead of throwing when the
      // write is rejected (stale last_modified_time, table already occupied,
      // or the invoice was already billed by another user).
      if (result?.message && typeof result.message === 'object' && 'status' in result.message && result.message.status === 'Failure') {
        showToast.error(isUpdatingOrder ? t('errors.order_modified') : t('errors.order_sync_failed'));
        if (isUpdatingOrder) setStaleOrder(orderId);
        return;
      }

      afterSave(result?.message, orderData, intent);
    } catch (error) {
      if (isServerAnswer(error)) sendGuard.settle();
      const refusal = parseServiceModeRefusal(error);
      if (refusal && orderData) {
        setRefusedOrder({ order: orderData, intent });
        setModeRefusal(refusal);
        return;
      }
      console.error('Failed to sync order:', error);
      if (isUpdatingOrder && isReloadRefusal(error)) setStaleOrder(orderId);
      showToast.error(parseFrappeError(error, t('errors.failed_process_order')));
    } finally {
      sendGuard.release();
      setSending(null);
    }
  };

  const closeModeRefusal = () => {
    setModeRefusal(null);
    setRefusedOrder(null);
  };

  // Resend the refused order with the override reason; the server checks the
  // role again and logs the reason on the POS Invoice.
  const handleModeOverride = async (reason: string) => {
    if (!refusedOrder) return;
    let result;
    try {
      const overrideData = { ...refusedOrder.order, mode_override_reason: reason };
      result = await syncOrder({ ...overrideData, request_id: sendGuard.requestIdFor(overrideData) });
      sendGuard.settle();
    } catch (error) {
      if (isServerAnswer(error)) sendGuard.settle();
      throw new Error(parseFrappeError(error, t('service_mode_refusal.override_failed')));
    }
    if (result?.message && typeof result.message === 'object' && 'status' in result.message && result.message.status === 'Failure') {
      throw new Error(t('errors.order_sync_failed'));
    }
    closeModeRefusal();
    afterSave(result?.message, refusedOrder.order, refusedOrder.intent);
  };

  /** Reads the saved order again and drops the changes made here. */
  const handleReload = async () => {
    if (!orderId) return;
    setReloading(true);
    try {
      const res = (await call.get('frappe.client.get', { doctype: 'POS Invoice', name: orderId })) as {
        message: POSInvoice;
      };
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
      <ShoppingBag className="w-10 h-10 text-muted-foreground mb-4" aria-hidden />
      <h3 className="text-base font-semibold text-foreground mb-1">{t('cart.empty_title')}</h3>
      <p className="text-sm text-muted-foreground max-w-xs">{t('cart.empty_subtitle')}</p>
      <p className="text-sm text-muted-foreground mt-2">{t('cart.click_to_add')}</p>
      {cleared?.context === context && (
        <div role="status" className="mt-6 flex items-center gap-3 rounded-md border border-border px-3 py-1">
          <span className="text-sm text-foreground">{t('cart.cleared')}</span>
          <Button variant="ghost" className="h-11 text-primary" onClick={() => restoreCart(cleared.lines)}>
            {t('common.undo')}
          </Button>
        </div>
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
  const canPay =
    selectedOrderType !== 'Aggregators' && derivePOSCapabilities(user, posProfile).canSettlePayment;
  const dineIn = selectedOrderType === DINE_IN;

  const sendLabel = isUpdatingOrder ? t('cart.update_order') : t('cart.send_to_kitchen');
  const buttons: Array<{ intent: SaveIntent; label: string }> = !canPay
    ? [{ intent: 'send', label: sendLabel }]
    : dineIn
      ? [{ intent: 'send', label: sendLabel }, { intent: 'pay', label: t('cart.save_and_pay') }]
      : [{ intent: 'pay', label: t('cart.save_and_pay') }, { intent: 'later', label: t('cart.save_pay_later') }];

  return (
    <aside
      aria-label={t('cart.view_order')}
      className={cn(
        'min-h-0 flex-col border-s border-border bg-card lg:static lg:z-auto lg:flex lg:w-96 lg:flex-shrink-0 lg:shadow-none',
        open ? 'absolute inset-y-0 end-0 z-30 flex w-full max-w-md shadow-xl' : 'hidden',
      )}
    >
      <div className="p-2 border-b border-border flex-shrink-0 space-y-2">
        <div className="flex justify-end lg:hidden">
          <Button ref={closeRef} variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close')}>
            <X className="w-5 h-5" />
          </Button>
        </div>
        <OrderTypeSelect disabled={isInteractionDisabled} />
        <CustomerSelect disabled={isInteractionDisabled} />
        {dineIn && (
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-foreground">{t('cart.pax')}</span>
            <div className="flex items-center gap-2">
              <Button
                onClick={handlePaxDecrement}
                variant="outline"
                size="icon"
                disabled={isInteractionDisabled || noOfPax <= MIN_PAX}
              >
                -
              </Button>
              <span className="w-8 text-center">{noOfPax}</span>
              <Button
                onClick={handlePaxIncrement}
                variant="outline"
                size="icon"
                disabled={isInteractionDisabled || noOfPax >= MAX_PAX}
              >
                +
              </Button>
            </div>
          </div>
        )}
      </div>

      {cartError && (
        <div role="alert" className="flex items-center gap-2 border-b border-destructive-tint-border bg-destructive-tint ps-4 text-sm text-destructive">
          <span className="flex-1 py-2">{cartError}</span>
          <Button variant="ghost" size="icon" onClick={clearCartError} aria-label={t('common.dismiss')}>
            <X className="w-4 h-4" />
          </Button>
        </div>
      )}
      {staleOrder !== null && staleOrder === orderId && (
        <div role="alert" className="border-b border-warning-tint-border bg-warning-tint px-4 py-3 text-sm text-foreground">
          <p>{t('cart.reload_needed')}</p>
          <Button variant="outline" className="mt-2 h-11 w-full" onClick={handleReload} disabled={reloading}>
            {reloading && <Loader2 className="w-4 h-4 animate-spin" />}
            {t('cart.reload_order')}
          </Button>
        </div>
      )}

      {orderLoading ? (
        <LoadingOrderUI />
      ) : activeOrders.length === 0 ? (
        <EmptyCartUI />
      ) : (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto px-3">
            {activeOrders.map((item) => {
              const headroom = remainingHeadroom(
                availabilityByItem[item.item],
                cartQtyForItem(activeOrders, item.item),
                isUpdatingOrder ? savedQtyByItem[item.item] : 0,
              );
              const atCapacity = headroom !== undefined && headroom <= 0;
              return (
                <div
                  key={item.uniqueId}
                  data-testid="cart-line"
                  className={cn('flex flex-col py-0.5 border-b border-border', isInteractionDisabled && 'opacity-50')}
                >
                  {/* Tapping the name is a shortcut; the 44px control for it is the options button below. */}
                  <button
                    type="button"
                    className="flex w-full flex-col items-stretch text-start"
                    onClick={() => handleEdit(item)}
                    disabled={isInteractionDisabled}
                  >
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 flex-1 font-medium text-foreground text-sm">{item.name}</span>
                      {orderId && showKotStatus && !item.unsent && kotState[item.item] && (
                        <Badge size="sm" variant={KOT_BADGE[kotState[item.item]].variant} data-testid="kot-status-badge">
                          {t(KOT_BADGE[kotState[item.item]].label)}
                        </Badge>
                      )}
                      <span className="text-sm font-semibold tabular-nums text-foreground">
                        {formatCurrency(calculateItemTotal(item))}
                      </span>
                    </span>
                    {item.selectedVariant && (
                      <span className="text-sm text-muted-foreground">{item.selectedVariant.name}</span>
                    )}
                    {item.selectedAddons && item.selectedAddons.length > 0 && (
                      <span className="text-sm text-muted-foreground">
                        {item.selectedAddons.map(addon => addon.name).join(', ')}
                      </span>
                    )}
                    {item.comment && <span className="text-sm text-warning-700">{item.comment}</span>}
                  </button>

                  <div className="flex items-center gap-2">
                    <Button
                      onClick={() => {
                        const newQuantity = Math.max(0, Math.round((item.quantity - 1) * 1000) / 1000);
                        if (newQuantity <= 0) {
                          removeFromOrder(item.uniqueId!);
                        } else {
                          updateQuantity(item.uniqueId!, newQuantity);
                        }
                      }}
                      variant="outline"
                      size="icon"
                      disabled={isInteractionDisabled}
                    >
                      -
                    </Button>
                    <span className="w-8 text-center tabular-nums">{item.quantity}</span>
                    <Button
                      onClick={() => updateQuantity(item.uniqueId!, Math.round((item.quantity + 1) * 1000) / 1000)}
                      variant="outline"
                      size="icon"
                      disabled={isInteractionDisabled || atCapacity}
                      title={atCapacity ? t('cart.insufficient_capacity') : undefined}
                    >
                      +
                    </Button>
                    <span className="flex-1" />
                    <Button
                      onClick={() => handleEdit(item)}
                      variant="ghost"
                      size="icon"
                      className="text-primary"
                      title={t('cart.item_options')}
                      aria-label={`${t('cart.item_options')}: ${item.name}`}
                      disabled={isInteractionDisabled}
                    >
                      <Edit className="w-4 h-4" />
                    </Button>
                    <Button
                      onClick={() => removeFromOrder(item.uniqueId!)}
                      variant="ghost"
                      size="icon"
                      className="text-destructive"
                      title={t('cart.remove_item')}
                      aria-label={`${t('cart.remove_item')}: ${item.name}`}
                      disabled={isInteractionDisabled}
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
            <Button
              onClick={() => {
                setCleared({ lines: activeOrders, context });
                clearOrder();
              }}
              variant="ghost"
              className="h-11 w-full text-muted-foreground my-2"
              disabled={isInteractionDisabled}
            >
              {t('cart.clear_cart')}
            </Button>
          </div>

          <div className="px-3 py-1 border-t border-border flex-shrink-0 bg-card space-y-1">
            <div className="flex justify-between items-center">
              <div className="flex items-center gap-2">
                <Button
                  onClick={() => setShowCommentDialog(true)}
                  variant="ghost"
                  size="icon"
                  className={orderComment ? 'text-primary' : 'text-muted-foreground'}
                  disabled={isInteractionDisabled}
                  title={orderComment ? t('cart.edit_comment') : t('cart.add_comment')}
                >
                  <MessageSquare className="w-4 h-4" />
                </Button>
                <span className="text-lg font-semibold">{t('cart.total')}</span>
              </div>
              <span className="text-lg font-semibold tabular-nums">{formatCurrency(total)}</span>
            </div>
            {buttons.map(({ intent, label }, index) => (
              <Button
                key={intent}
                onClick={() => handleSubmit(intent)}
                variant={index === 0 ? 'default' : 'outline'}
                size={index === 0 ? 'lg' : 'default'}
                className={cn('w-full', index > 0 && 'h-11')}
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
            {buttons.length > 1 && (
              <p className="text-center text-xs text-muted-foreground">{t('cart.both_send_kitchen')}</p>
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