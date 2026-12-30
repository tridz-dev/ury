import React, { useEffect, useMemo, useRef } from 'react';
import { Clock, User, UserCheck, Receipt, Printer, GitBranch, GitMerge, Minus } from 'lucide-react';
import { Badge, Button, Card, CardContent, cn } from '@ury/ui';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@ury/ui';
import { showToast } from '@ury/ui';
import OrderStatusSidebar from '../components/OrderStatusSidebar';
import { useRootStore } from '../store/root-store';
import { derivePOSCapabilities, formatCurrency, normalizeFrappeTime } from '@ury/core';
import { Spinner } from '@ury/ui';
import { Textarea } from '@ury/ui';
import { usePOSStore } from '../store/pos-store';
import { useNavigate, useSearchParams } from 'react-router-dom';
import BillSplitDialog from '../components/BillSplitDialog';
import BillMergeDialog from '../components/BillMergeDialog';
import OrderActionsMenu from '../components/OrderActionsMenu';
import SplitGroupPanel from '../components/SplitGroupPanel';
import MergedBillPanel from '../components/MergedBillPanel';
import OrderServiceActions from '../components/OrderServiceActions';
import ErrorState from '../components/common/ErrorState';
import { printOrder } from '../lib/print';
import { call } from '@ury/core';
import { splitBill, cancelOrder, reprintKot } from '../lib/order-api';
import {
  getOrdersTabForInvoice,
  getPaidOnline,
  getSplitGroup,
  getCombinedOrderTotals,
  payableTotal,
  isMergedBill,
  resolvePrintFormat,
  mapSplitGroupInvoiceToPOSInvoice,
  searchPosInvoice,
  type POSInvoice,
  type SplitGroupInvoice,
} from '../lib/invoice-api';
import {
  reduceOrderItemQty,
  isOrderTypeNotAllowedError,
  isLastItemCannotBeRemovedError,
} from '../lib/order-api';
import { parseFrappeError } from '@ury/core';
import { formatMergedTableLabel } from '../lib/table-utils';
import { prepaidOf } from '../lib/prepaid';
import { getActiveLanguage, t } from '../i18n';
import {
  getPrintWarningState,
  formatFrappeDatetime,
  type PrintWarningInput,
} from '../lib/invoice-print-warning';
import { orderTypeLabel, type OrderStatusType } from '../data/order-types';

const ORDER_STATUSES: string[] = ['Draft', 'Unbilled', 'Recently Paid', 'Paid', 'Consolidated', 'Return'];

function getOrderTableLabel(order: Pick<POSInvoice, 'restaurant_table' | 'custom_merged_tables'>) {
  if (!order.restaurant_table) return null;
  return formatMergedTableLabel(order.restaurant_table, order.custom_merged_tables);
}

function isOrderEditable(status: string) {
  return status === 'Draft' || status === 'Unbilled' || status === 'Recently Paid';
}

/** Still waiting for money, or for someone to close it. */
function isOpenBill(status: string) {
  return status === 'Draft' || status === 'Unbilled';
}

/** What the bill asks for, with the bill merged into it. */
function billTotal(order: POSInvoice) {
  return isMergedBill(order)
    ? payableTotal(order) + Math.round(order.custom_merged_total ?? 0)
    : payableTotal(order);
}

/** What the bill is known by at the counter: its table, or the customer. */
function orderTitle(order: POSInvoice) {
  const table = getOrderTableLabel(order);
  return table ? `${t('pos_ui.table')} ${table}` : order.customer_name || order.customer;
}

const prepaidFor = (order: POSInvoice) =>
  prepaidOf({ payable: billTotal(order), paid_online: Number(order.paid_online) || 0 });

/** What the pay button says; null when there is nothing a cashier can do until someone refunds. */
function payLabel(order: POSInvoice) {
  const { state, toCollect } = prepaidFor(order);
  if (state === 'over') return null;
  if (state === 'covered') return t('paid_online.close_bill');
  if (state === 'part') return t('payment.pay_button', { amount: formatCurrency(toCollect) });
  return t('orders.pay');
}

/** Green only when nothing is left to collect, so a bill with money still due is not handed over as paid. */
function PaidOnlineBadge({ order }: { order: POSInvoice }) {
  const due = isOpenBill(order.status) && prepaidFor(order).state === 'part';
  return (
    <Badge variant={due ? 'warning' : 'success'}>{t(due ? 'paid_online.part_badge' : 'paid_online.badge')}</Badge>
  );
}

function PaidOnlineNotice({ order }: { order: POSInvoice }) {
  const { state, paidOnline, toCollect, toRefund } = prepaidFor(order);
  if (state === 'none') return null;
  return (
    <div
      data-testid="paid-online-notice"
      className={cn(
        'mb-3 rounded-lg border p-3 text-sm text-foreground',
        state === 'covered' ? 'border-success-tint-border bg-success-tint' : 'border-warning-tint-border bg-warning-tint',
      )}
    >
      {state === 'covered' && <p>{t('paid_online.nothing_to_collect', { amount: formatCurrency(paidOnline) })}</p>}
      {state === 'part' && (
        <p>{t('paid_online.partial', { paid: formatCurrency(paidOnline), left: formatCurrency(toCollect) })}</p>
      )}
      {state === 'over' && (
        <>
          <p>
            {t('paid_online.over', {
              paid: formatCurrency(paidOnline),
              total: formatCurrency(billTotal(order)),
              refund: formatCurrency(toRefund),
            })}
          </p>
          <p className="font-medium">{t('paid_online.refund_first')}</p>
        </>
      )}
      <p className="mt-1 text-muted-foreground">{t('paid_online.edit_warning')}</p>
    </div>
  );
}

function isSplitBill(order: Pick<POSInvoice, 'split_total' | 'custom_split_group' | 'custom_split_from'>) {
  return (
    (order.split_total ?? 0) >= 2 ||
    !!order.custom_split_group ||
    !!order.custom_split_from
  );
}

function LinkTag({ icon: Icon, children }: { icon: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return (
    <Badge size="tag" variant="tagAccent">
      <Icon className="h-2.5 w-2.5" />
      {children}
    </Badge>
  );
}

export default function Orders() {
  const { 
    orders,
    orderLoading,
    ordersError,
    selectedStatus,
    pagination,
    selectedOrder,
    selectedOrderItems,
    selectedOrderTaxes,
    selectedOrderLoading,
    selectedOrderError,
    user,
    fetchOrders,
    setSelectedStatus,
    goToNextPage,
    goToPreviousPage,
    selectOrder,
    clearSelectedOrder,
    orderSearchQuery
  } = useRootStore();

  const posStore = usePOSStore();
  // The server's rule, as on the payment page: a billing role of the profile (a profile that names none limits
  // nobody), or Administrator or System Manager. Nothing is offered until the profile is known.
  const billingProfile = posStore.posProfile;
  const canSettle = Boolean(
    billingProfile &&
      (!billingProfile.role_allowed_for_billing?.length ||
        user?.name === 'Administrator' ||
        user?.roles?.includes('System Manager') ||
        derivePOSCapabilities(user, billingProfile).canSettlePayment),
  );
  const [params, setParams] = useSearchParams();
  const printWarningMinutes = posStore.posProfile?.custom_invoice_warning_time ?? 0;
  const [clockNow, setClockNow] = React.useState(() => Date.now());
  useEffect(() => {
    if (!printWarningMinutes) return;
    const timer = window.setInterval(() => setClockNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [printWarningMinutes]);

  const renderPrintWarning = (order: PrintWarningInput) => {
    const warning = getPrintWarningState(order, printWarningMinutes, clockNow);
    if (!warning.exceeded) return null;
    return (
      <Badge variant="danger">
        {warning.elapsedLabel}
      </Badge>
    );
  };
  const navigate = useNavigate();
  const mounted = useRef(false);
  const [cancelDialogOpen, setCancelDialogOpen] = React.useState(false);
  const [cancelReason, setCancelReason] = React.useState('');
  const [cancelLoading, setCancelLoading] = React.useState(false);
  const [editLoading, setEditLoading] = React.useState(false);
  const [showSplitDialog, setShowSplitDialog] = React.useState(false);
  const [showMergeDialog, setShowMergeDialog] = React.useState(false);
  const [orderActionsMenuOpen, setOrderActionsMenuOpen] = React.useState(false);
  const [isPrinting, setIsPrinting] = React.useState(false);
  const [canCancelInvoice, setCanCancelInvoice] = React.useState(false);
  const [reducingItemKey, setReducingItemKey] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (selectedOrder?.name) {
      call.get('frappe.client.has_permission', { doctype: 'POS Invoice', docname: selectedOrder.name, perm_type: 'cancel' })
        .then((res: any) => {
          setCanCancelInvoice(res?.message?.has_permission === true);
        })
        .catch(() => {
          setCanCancelInvoice(false);
        });
    } else {
      setCanCancelInvoice(false);
    }
  }, [selectedOrder?.name]);

  const canSplitBill = useMemo(() => {
    if (!selectedOrder || selectedOrderItems.length === 0) return false;

    const hasSplittableItems =
      selectedOrderItems.length >= 2 ||
      selectedOrderItems.some((item) => item.qty > 1);
    if (!hasSplittableItems) return false;

    // Tab label (Unbilled/Draft) is a UI filter; doc status is always "Draft" for open bills.
    // Use invoice_printed to distinguish pre-print vs post-print split eligibility.
    const invoicePrinted = String(selectedOrder.invoice_printed);
    return invoicePrinted === '0' || invoicePrinted === '1';
  }, [selectedOrder, selectedOrderItems]);

  const isSecondaryMergedBill = useMemo(() => {
    if (!selectedOrder) return false;
    return orders.some((order) => order.custom_merged_pos_invoice === selectedOrder.name);
  }, [orders, selectedOrder]);

  const canMergeBill = useMemo(() => {
    if (!selectedOrder || selectedOrderItems.length === 0) return false;
    if (!isOrderEditable(selectedOrder.status)) return false;
    if (isMergedBill(selectedOrder)) return false;
    if (isSecondaryMergedBill) return false;
    return true;
  }, [selectedOrder, selectedOrderItems, isSecondaryMergedBill]);

  const selectedOrderTotals = useMemo(() => {
    if (!selectedOrder) {
      return { grandTotal: 0, roundedTotal: 0 };
    }
    return getCombinedOrderTotals(selectedOrder);
  }, [selectedOrder]);

  useEffect(() => {
    setOrderActionsMenuOpen(false);
  }, [selectedOrder?.name]);

  // The selected bill and its tab stay in the address, so they survive a reload and a visit to the payment page.
  const showInAddress = (order?: string) => {
    const status = useRootStore.getState().selectedStatus;
    setParams(order ? { status, order } : { status }, { replace: true });
  };

  const openOrder = (order: POSInvoice) => {
    showInAddress(order.name);
    return selectOrder(order);
  };

  const closeOrder = () => {
    clearSelectedOrder();
    showInAddress();
  };

  const changeStatus = async (status: OrderStatusType) => {
    await setSelectedStatus(status);
    showInAddress();
  };

  useEffect(() => {
    const restore = async () => {
      const wanted = params.get('order') ?? useRootStore.getState().selectedOrder?.name;
      const status = params.get('status');
      if (status && ORDER_STATUSES.includes(status) && status !== useRootStore.getState().selectedStatus) {
        await setSelectedStatus(status as OrderStatusType);
      } else {
        await fetchOrders();
      }
      const state = useRootStore.getState();
      if (!wanted || state.ordersError) return;
      // Read the bill afresh: it may have been paid or printed since it was selected.
      const match = (rows?: POSInvoice[]) => rows?.find((o) => o.name === wanted);
      const found =
        match(state.orders) ??
        (await searchPosInvoice(wanted, state.selectedStatus).then((res) => match(res?.data), () => undefined));
      const current = useRootStore.getState().selectedOrder?.name;
      if (current && current !== wanted) return;
      if (found) await openOrder(found);
      else closeOrder();
    };
    void restore();
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return; // Skip the first run
    }
    fetchOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderSearchQuery]);


  const formatDateTime = (date: string, time: string) =>
    new Date(date + ' ' + normalizeFrappeTime(time)).toLocaleString(getActiveLanguage(), {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });

  const openPayment = (order: POSInvoice) => {
    if (selectedOrder?.name !== order.name) void openOrder(order);
    navigate(`/orders/${encodeURIComponent(order.name)}/pay`, { state: { from: '/orders' } });
  };

  const statusLabel = (status: string) =>
    status === 'Draft' ? t('orders.tabs.draft') : t(`order_status_types.${status.toLowerCase().replace(/ /g, '_')}`);

  // Who refunds is undecided, so a bill paid online is not cancelled, split or merged. The row on screen may be old:
  // ask again before acting.
  async function refusePaidOnline(order: POSInvoice) {
    const paidOnline = await getPaidOnline(order.name, order.restaurant_table);
    if (paidOnline <= 0) return;
    void selectOrder({ ...order, paid_online: paidOnline });
    void fetchOrders();
    throw new Error(t('paid_online.action_blocked'));
  }

  async function handleCancelOrder() {
    if (!selectedOrder) return;
    if (!cancelReason.trim()) {
      showToast.error(t('errors.enter_cancel_reason'));
      return;
    }
    setCancelLoading(true);
    try {
      await refusePaidOnline(selectedOrder);
      await cancelOrder(selectedOrder.name, cancelReason);
      showToast.success(t('success.order_cancelled'));
      setCancelDialogOpen(false);
      setCancelReason('');
      closeOrder();
      fetchOrders();
    } catch (err) {
      showToast.error(parseFrappeError(err, t('errors.failed_cancel_order')));
    } finally {
      setCancelLoading(false);
    }
  }

  async function handleEditOrder() {
    if (!selectedOrder) return;
    setEditLoading(true);
    try {
      const res = await fetch(`/api/method/frappe.client.get?doctype=POS+Invoice&name=${selectedOrder.name}`);
      if (!res.ok) throw new Error('Failed to fetch order details');
      const data = await res.json();
      const order = data.message;
      // Fill POS store
      posStore.resetOrderState();
      posStore.setSelectedOrderType(order.order_type);
      posStore.setOrderForUpdate(order.name, order.modified);
      if (order.restaurant_table) {
        posStore.setSelectedTable(order.restaurant_table, order.custom_restaurant_room || null,true);
      }
      posStore.setSelectedCustomer({ id: order.customer, name: order.customer_name, phone: order.mobile_number });
      if (order.order_type === 'Aggregators') {
        const aggregator = order.custom_aggregator_id || order.customer;
        posStore.setSelectedAggregator({ customer: aggregator });
        void posStore.fetchAggregatorMenu(aggregator);
      }
      // Saving sends both, so the edit must start from the saved values.
      posStore.setNoOfPax(Number(order.no_of_pax) || 1);
      posStore.setOrderComment(order.custom_comments || '');
      // Fill cart
      posStore.loadOrderItems(order.items || []);
      if (Number(selectedOrder.paid_online) > 0) showToast.warning(t('paid_online.edit_warning'));
      // Redirect to POS page
      navigate('/register');
    } catch (err) {
      showToast.error(parseFrappeError(err, t('errors.failed_edit_order')));
    } finally {
      setEditLoading(false);
    }
  }

  // Reduces a saved/printed order's line item by 1 (or removes it at qty 1)
  // via `reduce_order_item_qty` — a partial cancel-KOT is generated
  // server-side for the delta. Only permitted for the invoice's Order Type
  // when the POS Profile's allow-list includes it; that rejection is
  // surfaced as a specific message rather than a generic failure toast.
  async function handleReduceItemQty(item: (typeof selectedOrderItems)[number]) {
    if (!selectedOrder) return;
    setReducingItemKey(item.name);
    try {
      // `item.name` is the real POS Invoice Item child-table row name (see
      // `getPOSInvoiceItems`/`POSInvoiceItem` in invoice-api.ts) — the
      // authoritative selector `reduce_order_item_qty` matches on, not a
      // locally-derived key.
      const newQty = item.qty - 1;
      const result = await reduceOrderItemQty(selectedOrder.name, item.name, newQty);
      const kotNames = result.cancel_kot_names?.length ? result.cancel_kot_names.join(', ') : null;
      showToast.success(
        newQty === 0
          ? t('orders.item_removed', { item: item.item_name, kot: kotNames || t('orders.cancel_kot_generated') })
          : t('orders.item_reduced', {
              item: item.item_name,
              qty: newQty,
              kot: kotNames || t('orders.cancel_kot_generated'),
            })
      );
      await selectOrder(selectedOrder);
    } catch (err) {
      const parsedMessage = parseFrappeError(err) || (err instanceof Error ? err.message : null);
      if (isOrderTypeNotAllowedError(parsedMessage)) {
        showToast.error(t('orders.qty_reduction_not_allowed', { order_type: orderTypeLabel(selectedOrder.order_type) }));
      } else if (isLastItemCannotBeRemovedError(parsedMessage)) {
        showToast.error(t('orders.last_item_cannot_remove'));
      } else {
        showToast.error(parsedMessage || t('orders.reduce_failed'));
      }
    } finally {
      setReducingItemKey(null);
    }
  }

  async function handlePrintOrder() {
    if (!selectedOrder || !posStore.posProfile) return;
    setIsPrinting(true);
    try {
      await printOrder({
        orderId: selectedOrder.name,
        posProfile: posStore.posProfile,
        printFormat: resolvePrintFormat(selectedOrder, posStore.posProfile.print_format),
      });
      showToast.success(t('success.printed'));
      const wasPrinted = Number(selectedOrder.invoice_printed) === 1;
      const printed = {
        ...selectedOrder,
        invoice_printed: 1,
        custom_printing_time: wasPrinted
          ? selectedOrder.custom_printing_time ?? null
          : formatFrappeDatetime(new Date()),
      };
      // A printed table bill moves to "To pay": follow it there, still open.
      if (selectedStatus === 'Unbilled') {
        await setSelectedStatus('Draft');
        await openOrder(useRootStore.getState().orders.find((o) => o.name === printed.name) ?? printed);
      } else {
        await selectOrder(printed);
      }
    } catch (err: any) {
      showToast.error(t('errors.print_failed', { reason: err?.message || String(err) }));
    } finally {
      setIsPrinting(false);
    }
  }

  const canReprintKOT = Boolean(selectedOrder) && Boolean(posStore.posProfile?.enable_kot_reprint);

  async function handleKOTReprint() {
    if (!selectedOrder) return;
    try {
      await reprintKot(selectedOrder.name);
      showToast.success(t('success.kot_reprinted'));
    } catch (error) {
      console.error('Failed to reprint KOT:', error);
      showToast.error(error instanceof Error ? error.message : t('orders.reprint_kot_failed'));
    }
  }

  async function handleSplitBill(payload: {
    itemsToMove: Array<{ name: string; qty: number }>;
    customer?: string;
  }) {
    if (!selectedOrder) return;
    await refusePaidOnline(selectedOrder);
    const result = await splitBill(selectedOrder.name, payload.itemsToMove, payload.customer);
    showToast.success(t('bill_split.split_success', { invoice: result.new_invoice }));

    const childOnUnbilledTab =
      !!selectedOrder.restaurant_table &&
      String(selectedOrder.invoice_printed) === '1';

    if (childOnUnbilledTab) {
      await changeStatus('Unbilled');
    } else {
      await fetchOrders();
    }

    const splitGroup = await getSplitGroup(result.new_invoice).catch(() => null);
    if (splitGroup?.invoices?.length) {
      const enriched = new Map(
        splitGroup.invoices.map((inv) => [inv.name, mapSplitGroupInvoiceToPOSInvoice(inv)])
      );
      useRootStore.setState((state) => ({
        orders: state.orders.map((o) => ({ ...o, ...enriched.get(o.name) })),
      }));
    }

    const newInvoice = splitGroup?.invoices.find((inv) => inv.name === result.new_invoice);
    if (newInvoice) {
      await openOrder(mapSplitGroupInvoiceToPOSInvoice(newInvoice));
      return;
    }

    const newOrder = useRootStore.getState().orders.find((o) => o.name === result.new_invoice);
    if (newOrder) {
      await openOrder(newOrder);
    }
  }

  async function handleMergeBill() {
    if (!selectedOrder) return;
    await fetchOrders();
    const updated = useRootStore.getState().orders.find((o) => o.name === selectedOrder.name);
    if (updated) {
      await openOrder(updated);
    }
  }

  async function openSecondaryInvoice(invoiceName: string) {
    const inList = orders.find((o) => o.name === invoiceName);
    if (inList) {
      await openOrder(inList);
      return;
    }
    await fetchOrders();
    const refreshed = useRootStore.getState().orders.find((o) => o.name === invoiceName);
    if (refreshed) {
      await openOrder(refreshed);
    }
  }

  async function openRelatedInvoice(sibling: SplitGroupInvoice) {
    const tab = getOrdersTabForInvoice(sibling, {
      paidLimit: posStore.posProfile?.paid_limit,
      viewAllStatus: posStore.posProfile?.view_all_status,
    });

    if (tab !== selectedStatus) {
      await changeStatus(tab);
    }

    const inList = useRootStore.getState().orders.find((o) => o.name === sibling.name);
    await openOrder(inList ?? mapSplitGroupInvoiceToPOSInvoice(sibling));
  }

  const paidOnline = Number(selectedOrder?.paid_online) || 0;
  const editable = Boolean(selectedOrder) && isOrderEditable(selectedOrder!.status);
  // Money already received matters to the footer only while the bill is still open.
  const owing = editable && paidOnline > 0;

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-background lg:flex-row">
      <OrderStatusSidebar selectedStatus={selectedStatus} setSelectedStatus={changeStatus} />

      <div className="flex flex-1 min-h-0 min-w-0">
        {/* Order cards, with the pager always in view under them */}
        <div className="flex flex-1 min-w-0 flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto bg-muted p-grid-gap">
            {ordersError ? (
              <ErrorState title={t('orders.failed_to_load')} description={ordersError} onRetry={() => fetchOrders()} />
            ) : orderLoading ? (
              <div className="flex items-center justify-center h-full">
                <Spinner message={t('common.loading')} />
              </div>
            ) : orders.length === 0 ? (
              <p className="mt-10 text-center text-muted-foreground">{t('orders.no_orders_found')}</p>
            ) : (
              <div className="mx-auto grid max-w-screen-xl grid-cols-1 gap-grid-gap lg:grid-cols-2 2xl:grid-cols-3">
                {orders.map((order) => {
                  const splitBill = isSplitBill(order);
                  const mergedBill = isMergedBill(order);
                  const paid = Number(order.paid_online) || 0;
                  const action = canSettle && isOpenBill(order.status) ? payLabel(order) : undefined;

                  return (
                    <Card
                      key={order.name}
                      className={cn(
                        'flex flex-col overflow-hidden bg-card p-0 hover:bg-accent',
                        selectedOrder?.name === order.name && 'ring-2 ring-ring',
                        (splitBill || mergedBill) && 'border-s-4 border-s-primary',
                      )}
                    >
                      <CardContent className="flex h-full flex-col p-0">
                        <button
                          type="button"
                          aria-current={selectedOrder?.name === order.name ? 'true' : undefined}
                          className="flex w-full flex-1 flex-col gap-1 p-3 text-start"
                          onClick={() => openOrder(order)}
                        >
                          <span className="flex items-start justify-between gap-2">
                            <span dir="auto" className="min-w-0 line-clamp-2 break-words text-base font-semibold text-foreground">
                              {orderTitle(order)}
                            </span>
                            <span className="shrink-0 text-base font-semibold text-foreground tabular-nums">
                              {formatCurrency(billTotal(order))}
                            </span>
                          </span>
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <Clock className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">
                              {orderTypeLabel(order.order_type)} • {formatDateTime(order.posting_date, order.posting_time)}
                            </span>
                          </span>
                          <span className="text-xs text-muted-foreground" dir="ltr">
                            {order.name}
                          </span>
                          {mergedBill && order.custom_merged_pos_invoice && (
                            <span className="text-xs text-primary">
                              {t('bill_merge.includes_bill', { invoice: order.custom_merged_pos_invoice })}
                            </span>
                          )}
                          {splitBill && order.custom_split_from && (
                            <span className="text-xs text-primary">
                              {t('bill_split.split_from', { invoice: order.custom_split_from })}
                            </span>
                          )}
                          <span className="flex flex-wrap items-center gap-1">
                            {paid > 0 && <PaidOnlineBadge order={order} />}
                            {mergedBill && <LinkTag icon={GitMerge}>{t('bill_merge.merged_bill')}</LinkTag>}
                            {splitBill && (
                              <LinkTag icon={GitBranch}>
                                {(order.split_total ?? 0) >= 2
                                  ? t('bill_split.split_indicator', {
                                      index: order.split_index ?? 0,
                                      total: order.split_total ?? 0,
                                    })
                                  : t('bill_split.split_bill')}
                              </LinkTag>
                            )}
                            {renderPrintWarning(order)}
                          </span>
                        </button>
                        {action && (
                          <div className="px-3 pb-3">
                            <Button variant="outline" className="h-11 w-full" onClick={() => openPayment(order)}>
                              {action}
                            </Button>
                          </div>
                        )}
                        {action === null && (
                          <p className="px-3 pb-3 text-xs text-muted-foreground">{t('paid_online.refund_first')}</p>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
          {!orderLoading && !ordersError && (
            <div className="flex shrink-0 items-center justify-center gap-x-4 border-t border-border bg-card p-2">
              <Button
                onClick={goToPreviousPage}
                disabled={pagination.currentPage === 1}
                variant="outline"
                className="h-11"
              >
                {t('orders.pagination.previous')}
              </Button>
              <span className="text-sm text-muted-foreground">
                {t('orders.pagination.page', { number: pagination.currentPage.toString() })}
              </span>
              <Button onClick={goToNextPage} disabled={!pagination.hasNextPage} variant="outline" className="h-11">
                {t('orders.pagination.next')}
              </Button>
            </div>
          )}
        </div>

        {/* Order details: part of the layout, so it never covers the bottom bar */}
        <div className="flex w-80 shrink-0 flex-col border-s border-border bg-card xl:w-96">
          {!selectedOrder ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center text-muted-foreground">
              <p className="mb-2 text-lg font-medium">{t('order.select_to_view')}</p>
              <p className="text-sm">{t('orders.click_to_view')}</p>
            </div>
          ) : selectedOrderLoading ? (
            <div className="flex items-center justify-center h-full">
              <Spinner message={t('common.loading')} />
            </div>
          ) : selectedOrderError ? (
            <ErrorState
              title={t('orders.failed_to_load_details')}
              description={selectedOrderError}
              onRetry={() => selectOrder(selectedOrder)}
              className="p-page-x"
            />
          ) : (
            <>
              {/* Fixed Header */}
              <div className="border-b border-border px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <h2 dir="auto" className="line-clamp-2 break-words text-lg font-semibold text-foreground">{orderTitle(selectedOrder)}</h2>
                    <p className="truncate text-xs text-muted-foreground">
                      <span dir="ltr">{selectedOrder.name}</span>
                    </p>
                    <div className="mt-1">
                      {paidOnline > 0 ? (
                        <PaidOnlineBadge order={selectedOrder} />
                      ) : (
                        <Badge variant="secondary">{statusLabel(selectedOrder.status)}</Badge>
                      )}
                    </div>
                  </div>
                  {editable && (
                    <OrderActionsMenu
                      isOpen={orderActionsMenuOpen}
                      onOpenChange={setOrderActionsMenuOpen}
                      showEdit
                      editDisabled={editLoading}
                      onEdit={handleEditOrder}
                      showMergeBill={canMergeBill}
                      onMergeBill={() => setShowMergeDialog(true)}
                      showSplitBill={canSplitBill}
                      onSplitBill={() => setShowSplitDialog(true)}
                      showReprintKOT={canReprintKOT}
                      onReprintKOT={handleKOTReprint}
                      showCancel={canCancelInvoice}
                      onCancel={() => setCancelDialogOpen(true)}
                      blockedReason={paidOnline > 0 ? t('paid_online.action_blocked') : undefined}
                    />
                  )}
                </div>
                <OrderServiceActions invoice={selectedOrder.name} editable={editable} />
                {(isSplitBill(selectedOrder) || isMergedBill(selectedOrder)) && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {isSplitBill(selectedOrder) ? (
                      <LinkTag icon={GitBranch}>
                        {(selectedOrder.split_total ?? 0) >= 2
                          ? t('bill_split.split_indicator', {
                              index: selectedOrder.split_index ?? 0,
                              total: selectedOrder.split_total ?? 0,
                            })
                          : t('bill_split.split_bill')}
                      </LinkTag>
                    ) : null}
                    {isMergedBill(selectedOrder) ? (
                      <LinkTag icon={GitMerge}>{t('bill_merge.merged_bill')}</LinkTag>
                    ) : null}
                  </div>
                )}
              </div>
              {/* Cancel Order Dialog */}
              <Dialog open={cancelDialogOpen} onOpenChange={setCancelDialogOpen}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{t('order.cancel_order')}</DialogTitle>
                    <DialogDescription>{t('errors.enter_cancel_reason')}</DialogDescription>
                  </DialogHeader>
                  <div className="px-6 mb-3">
                    <Textarea
                      placeholder={t('order.enter_cancel_reason')}
                      value={cancelReason}
                      onChange={e => setCancelReason(e.target.value)}
                      disabled={cancelLoading}
                      autoFocus
                    />
                  </div>
                  <DialogFooter>
                    <Button variant="outline" className="h-11" onClick={() => setCancelDialogOpen(false)} disabled={cancelLoading}>
                      {t('orders.keep_order')}
                    </Button>
                    <Button variant="danger" className="h-11" onClick={handleCancelOrder} disabled={cancelLoading}>
                      {cancelLoading ? t('common.cancelling') : t('orders.cancel_order')}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              {/* Scrollable Content Area */}
              <div className="flex-1 min-h-0 overflow-y-auto p-4">
                {editable && <PaidOnlineNotice order={selectedOrder} />}

                <SplitGroupPanel invoiceName={selectedOrder.name} onOpenInvoice={openRelatedInvoice} />

                <MergedBillPanel order={selectedOrder} onOpenSecondary={openSecondaryInvoice} />

                <div className="mb-4 grid grid-cols-2 gap-2 text-sm">
                  <div className="flex min-w-0 items-center gap-2">
                    <User className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium text-foreground">{selectedOrder.customer}</span>
                  </div>
                  <div className="flex min-w-0 items-center gap-2">
                    <UserCheck className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate text-muted-foreground">{selectedOrder.waiter}</span>
                  </div>
                  <div className="flex min-w-0 items-center gap-2">
                    <Clock className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate text-muted-foreground">
                      {formatDateTime(selectedOrder.posting_date, selectedOrder.posting_time)}
                    </span>
                  </div>
                  {selectedOrder.restaurant_table && (
                    <div className="flex min-w-0 items-center gap-2">
                      <Receipt className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="truncate text-muted-foreground">{getOrderTableLabel(selectedOrder)}</span>
                    </div>
                  )}
                </div>

                {/* Order Items */}
                <div className="mb-4">
                  <h3 className="mb-2 text-base font-semibold text-foreground">{t('order.items_title')}</h3>
                  <div>
                    {/* qty === 0 rows are a fully-reduced item kept server-side
                        (zeroed, not deleted -- see ury_pos_invoice_qty_reduction's
                        full-removal note) and must stay hidden here. */}
                    {selectedOrderItems.filter((item) => !item.is_disposable && item.qty > 0).map((item, index) => {
                      const discountPercentage = item.rate < item.price_list_rate
                        ? Math.round(((item.price_list_rate - item.rate) / item.price_list_rate) * 100)
                        : null;
                      const canReduceQty =
                        String(selectedOrder.invoice_printed) === '1' &&
                        editable &&
                        !isMergedBill(selectedOrder) &&
                        item.qty > 0;
                      const isReducingThisItem = reducingItemKey === item.name;

                      return (
                        <div key={index} className="flex items-center justify-between gap-2 border-b border-border py-2">
                          {canReduceQty && (
                            <Button
                              variant="outline"
                              size="icon"
                              onClick={() => handleReduceItemQty(item)}
                              disabled={isReducingThisItem}
                              aria-label={t('orders.reduce_qty_of', { item: item.item_name })}
                              className="shrink-0"
                            >
                              {isReducingThisItem ? (
                                <Spinner className="h-4 w-4" hideMessage message="" />
                              ) : (
                                <Minus className="h-4 w-4" />
                              )}
                            </Button>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <p className="text-sm font-medium text-foreground">{item.item_name}</p>
                              {discountPercentage !== null && (
                                <Badge variant="danger" className="shrink-0">
                                  -{discountPercentage}%
                                </Badge>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground">{t('orders.qty_label', { qty: item.qty })}</p>
                          </div>
                          <p className="shrink-0 text-sm font-semibold text-foreground tabular-nums">
                            {formatCurrency(item.amount)}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Taxes */}
                {selectedOrderTaxes.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-base font-semibold text-foreground">{t('order.taxes_charges')}</h3>
                    {selectedOrderTaxes.map((tax, index) => (
                      <div key={index} className="flex items-center justify-between py-1 text-sm">
                        <span className="text-muted-foreground">{tax.description}</span>
                        <span className="font-medium text-foreground tabular-nums">{formatCurrency(tax.rate)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Total, then Print and Pay */}
              <div className="shrink-0 border-t border-border bg-muted p-4">
                <div className="mb-3 flex items-baseline justify-between gap-2">
                  <span className="text-sm text-muted-foreground">
                    {owing
                      ? t('payment.total_to_pay')
                      : isMergedBill(selectedOrder)
                        ? t('bill_merge.combined_total')
                        : t('payment.total')}
                  </span>
                  <span className="whitespace-nowrap text-xl font-bold text-foreground tabular-nums">
                    {formatCurrency(
                      owing
                        ? prepaidFor(selectedOrder).toCollect
                        : isMergedBill(selectedOrder)
                          ? selectedOrderTotals.roundedTotal
                          : payableTotal(selectedOrder),
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="lg"
                    className={cn('gap-2', !(editable && canSettle) && 'flex-1')}
                    onClick={handlePrintOrder}
                    disabled={isPrinting}
                  >
                    {isPrinting ? (
                      <Spinner className="h-5 w-5" hideMessage message={t('common.loading')} />
                    ) : (
                      <Printer className="h-5 w-5" />
                    )}
                    {t('order.print')}
                  </Button>
                  {editable && canSettle && payLabel(selectedOrder) && (
                    <Button size="lg" className="flex-1" onClick={() => openPayment(selectedOrder)}>
                      {payLabel(selectedOrder)}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      {selectedOrder && (
        <BillMergeDialog
          open={showMergeDialog}
          onOpenChange={setShowMergeDialog}
          invoiceName={selectedOrder.name}
          onConfirm={handleMergeBill}
        />
      )}
      {selectedOrder && (
        <BillSplitDialog
          open={showSplitDialog}
          onOpenChange={setShowSplitDialog}
          invoiceName={selectedOrder.name}
          items={selectedOrderItems}
          sourceCustomer={
            selectedOrder.customer
              ? { id: selectedOrder.customer, name: selectedOrder.customer, phone: selectedOrder.mobile_number }
              : null
          }
          onConfirm={handleSplitBill}
        />
      )}
    </div>
  );
};
