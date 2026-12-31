import React, { useEffect, useMemo, useRef } from 'react';
import { isUnnamedCustomer } from '../lib/unnamed-customer';
import { Printer, ReceiptText, UtensilsCrossed } from 'lucide-react';
import SectionTitle from '../components/common/SectionTitle';
import DangerButton from '../components/common/DangerButton';
import { Badge, Button, Card, CardContent, cn } from '@ury/ui';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@ury/ui';
import { showToast, accentBarClass, surfaceClass } from '@ury/ui';
import { useTillAlerts } from '../store/till-alerts';
import OrderStatusSidebar from '../components/OrderStatusSidebar';
import { useRootStore } from '../store/root-store';
import { formatCurrency, normalizeFrappeTime } from '@ury/core';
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
import RemoveSentItemsDialog from '../components/RemoveSentItemsDialog';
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
import { mayTakePayment } from '../lib/may-take-payment';
import { parseFrappeError } from '@ury/core';
import { formatMergedTableLabel } from '../lib/table-utils';
import { prepaidOf } from '../lib/prepaid';
import { useOpenOrderTap } from '../lib/register-turn';
import { isUnanswered } from '../lib/pending-send';
import { NoAnswerError, READ_LIMIT_MS, SEND_LIMIT_MS, withTimeLimit } from '../lib/time-limit';
import { getActiveLanguage, t } from '../i18n';
import {
  getPrintWarningState,
  formatFrappeDatetime,
  type PrintWarningInput,
} from '../lib/invoice-print-warning';
import { ORDER_TYPES, orderTypeLabel, type OrderStatusType } from '../data/order-types';

/** The icon the register shows for the same order type. */
function TypeIcon({ type }: { type?: string }) {
  const Icon = ORDER_TYPES.find((entry) => entry.value === type)?.icon ?? ReceiptText;
  return <Icon className="h-5 w-5" />;
}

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
      {/* The rest of the time it is said when the edit starts. */}
      {state === 'over' && <p className="mt-1 text-muted-foreground">{t('paid_online.edit_warning')}</p>}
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

/** The last five digits, which is what staff read out. An amended bill keeps its suffix. */
const shortNumber = (name: string) => {
  const [, digits, suffix = ''] = name.match(/(\d+)(-\d{1,2})?$/) ?? [];
  return digits ? `#${digits.slice(-5)}${suffix}` : name;
};

/** Minutes within the hour, the time today, and only the date before that. */
function cardTime(order: POSInvoice, now: number) {
  const at = new Date(order.posting_date + ' ' + normalizeFrappeTime(order.posting_time));
  const minutes = Math.floor((now - at.getTime()) / 60_000);
  if (minutes < 60 && minutes > -5) return t('orders.age_minutes', { n: Math.max(0, minutes) });
  const today = at.toDateString() === new Date(now).toDateString();
  return at.toLocaleString(
    getActiveLanguage(),
    today ? { hour: 'numeric', minute: 'numeric' } : { month: 'short', day: 'numeric' },
  );
}

function SummaryRow({ label, amount, deducted }: { label: string; amount: number; deducted?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      {/* Isolated, or Arabic moves the minus to the other end. */}
      <bdi className="font-medium text-foreground tabular-nums">{deducted ? `-${formatCurrency(amount)}` : formatCurrency(amount)}</bdi>
    </div>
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
  const canSettle = mayTakePayment(user, posStore.posProfile);
  const [params, setParams] = useSearchParams();
  const printWarningMinutes = posStore.posProfile?.custom_invoice_warning_time ?? 0;
  const [clockNow, setClockNow] = React.useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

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
  // What a cancelled bill leaves to be refunded, while the cashier is being told.
  const [refundNotice, setRefundNotice] = React.useState(0);
  const [editLoading, setEditLoading] = React.useState(false);
  const startTap = useOpenOrderTap();
  const [showSplitDialog, setShowSplitDialog] = React.useState(false);
  const [showMergeDialog, setShowMergeDialog] = React.useState(false);
  const [orderActionsMenuOpen, setOrderActionsMenuOpen] = React.useState(false);
  const [isPrinting, setIsPrinting] = React.useState(false);
  const [canCancelInvoice, setCanCancelInvoice] = React.useState(false);
  const [showRemoveSent, setShowRemoveSent] = React.useState(false);

  React.useEffect(() => {
    if (selectedOrder?.name) {
      // The server applies the same rule when cancelling: a paid bill needs a manager.
      call.get('ury.ury.doctype.ury_order.ury_order.can_cancel_order', { invoice_id: selectedOrder.name })
        .then((res: any) => {
          setCanCancelInvoice(res?.message === true);
        })
        .catch(() => {
          setCanCancelInvoice(false);
        });
    } else {
      setCanCancelInvoice(false);
    }
  }, [selectedOrder?.name, selectedOrder?.status]);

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
    setShowRemoveSent(false);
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
      const search = (tab: string) => searchPosInvoice(wanted, tab).then((res) => match(res?.data), () => undefined);
      let found = match(state.orders) ?? (await search(state.selectedStatus));
      // Printing moves a table bill from Unbilled to Draft, and the address the browser goes back to still
      // names the old tab. Look in the other open tab before dropping the bill.
      const other = ({ Unbilled: 'Draft', Draft: 'Unbilled' } as const)[state.selectedStatus as 'Unbilled' | 'Draft'];
      if (!found && other) {
        found = await search(other);
        if (found) await setSelectedStatus(other);
      }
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

  // A bill paid online is not split or merged: who holds which part of the money would be lost. Cancelling is the
  // server's call: it asks a manager for the refund, or refuses. The row on screen may be old: ask again before acting.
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
      const refundDue = await cancelOrder(selectedOrder.name, cancelReason);
      // A refund stays on screen until it is read; a toast would be gone before the guest is told.
      if (refundDue > 0) {
        setRefundNotice(refundDue);
        useTillAlerts.getState().add(t('paid_online.refund_task', { amount: formatCurrency(refundDue) }));
      }
      else showToast.success(t('success.order_cancelled'));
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
    const goOn = startTap();
    setEditLoading(true);
    try {
      const res = await fetch(`/api/method/frappe.client.get?doctype=POS+Invoice&name=${selectedOrder.name}`);
      if (!res.ok) throw new Error('Failed to fetch order details');
      const data = await res.json();
      if (!goOn()) return;
      const order = data.message;
      posStore.restoreOrderForEdit(order);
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
    }
  }

  async function handlePrintOrder(order: POSInvoice | null = selectedOrder) {
    if (!order || !posStore.posProfile) return;
    setIsPrinting(true);
    try {
      await printOrder({
        orderId: order.name,
        posProfile: posStore.posProfile,
        printFormat: resolvePrintFormat(order, posStore.posProfile.print_format),
      });
      showToast.success(t('success.printed'));
      const wasPrinted = Number(order.invoice_printed) === 1;
      const printed = {
        ...order,
        invoice_printed: 1,
        custom_printing_time: wasPrinted
          ? order.custom_printing_time ?? null
          : formatFrappeDatetime(new Date()),
      };
      // The card reads the list row, which would otherwise still say unprinted.
      useRootStore.setState((state) => ({
        orders: state.orders.map((row) =>
          row.name === printed.name
            ? { ...row, invoice_printed: 1, custom_printing_time: printed.custom_printing_time }
            : row,
        ),
      }));
      // A printed table bill moves to "To pay": follow it there, still open.
      if (selectedStatus === 'Unbilled') {
        await setSelectedStatus('Draft');
        await openOrder(useRootStore.getState().orders.find((o) => o.name === printed.name) ?? printed);
      } else {
        await selectOrder(printed);
      }
    } catch (err: any) {
      const failed = t('errors.print_failed', { reason: err?.message || String(err) });
      showToast.error(failed);
      useTillAlerts.getState().add(failed);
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
      const failed = error instanceof Error ? error.message : t('orders.reprint_kot_failed');
      showToast.error(failed);
      useTillAlerts.getState().add(`${selectedOrder.name}: ${failed}`);
    }
  }

  async function handleSplitBill(payload: {
    itemsToMove: Array<{ name: string; qty: number }>;
    customer?: string;
  }) {
    if (!selectedOrder) return;
    const order = selectedOrder;
    try {
      await withTimeLimit(refusePaidOnline(order), READ_LIMIT_MS);
    } catch (error) {
      // Nothing has been split yet, so the cashier may try again.
      throw error instanceof NoAnswerError ? new Error(t('bill_split.split_not_started')) : error;
    }
    let result: Awaited<ReturnType<typeof splitBill>>;
    try {
      result = await withTimeLimit(splitBill(order.name, payload.itemsToMove, payload.customer), SEND_LIMIT_MS);
    } catch (error) {
      if (!isUnanswered(error)) throw error;
      // The server cannot tell a second try from a new split, so none is offered: the dialog closes and the
      // bills are read again for the cashier to check.
      const unclear = t('bill_split.split_unclear', { invoice: order.name });
      showToast.warning(unclear, { autoClose: false });
      useTillAlerts.getState().add(unclear);
      closeOrder();
      void fetchOrders();
      return;
    }
    showToast.success(t('bill_split.split_success', { invoice: result.new_invoice }));
    // The split is done: the dialog does not wait for the lists to be read.
    showSplit(order, result).catch((error) => console.error('Could not show the split bill:', error));
  }

  async function showSplit(order: POSInvoice, result: Awaited<ReturnType<typeof splitBill>>) {
    const childOnUnbilledTab =
      !!order.restaurant_table &&
      String(order.invoice_printed) === '1';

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
  // qty 0 rows are fully reduced items the server keeps (zeroed, not deleted): never shown.
  const shownItems = selectedOrderItems.filter((item) => !item.is_disposable && item.qty > 0);
  // The kitchen has a printed bill's dishes. Taking one off sends it a cancel ticket.
  const canRemoveSent =
    editable && String(selectedOrder?.invoice_printed) === '1' && !isMergedBill(selectedOrder!) && shownItems.length > 0;

  // A walk-in's name says nothing, so its bill number leads.
  const profile = posStore.posProfile;
  const isWalkIn = (order: POSInvoice) => !order.restaurant_table && isUnnamedCustomer(profile, order.customer);
  const billTitle = (order: POSInvoice) =>
    isWalkIn(order) ? `${shortNumber(order.name)} ${orderTitle(order)}` : orderTitle(order);
  const onePage = pagination.currentPage === 1 && !pagination.hasNextPage;
  // One column for the card's action, held by every card of the list, so the amounts share an edge.
  const actionColumn = canSettle && orders.some((order) => isOpenBill(order.status));
  // The payment page's rule: unless the profile lets payment go without printing, the bill is printed first.
  const printOptional =
    Number(profile?.enable_payment_without_printing) === 1 ||
    Number(profile?.custom_enable_payment_without_printing) === 1;

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-background lg:flex-row">
      <OrderStatusSidebar selectedStatus={selectedStatus} setSelectedStatus={changeStatus} />

      <div className="flex flex-1 min-h-0 min-w-0">
        {/* Order cards, with the pager always in view under them */}
        <div className="flex flex-1 min-w-0 flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto bg-muted p-grid-gap">
            {ordersError ? (
              <ErrorState
                title={t('orders.load_failed')}
                description={t('orders.load_failed_help')}
                onRetry={() => fetchOrders()}
              />
            ) : orderLoading ? (
              <div className="flex items-center justify-center h-full">
                <Spinner message={t('common.loading')} />
              </div>
            ) : orders.length === 0 ? (
              <div className="mt-10 space-y-1 text-center text-muted-foreground">
                <p className="font-medium">{t('orders.no_orders_found')}</p>
                <p className="text-sm">
                  {t(`orders.tab_help.${selectedStatus.toLowerCase().replace(/ /g, '_')}`, {
                    count: posStore.posProfile?.paid_limit ?? 0,
                  })}
                </p>
              </div>
            ) : (
              // Two columns only where each card is wide enough for a name, its amount and Pay.
              <div className="mx-auto grid max-w-screen-xl grid-cols-[repeat(auto-fill,minmax(min(24rem,100%),1fr))] items-start gap-2">
                {orders.map((order) => {
                  const splitBill = isSplitBill(order);
                  const mergedBill = isMergedBill(order);
                  const paid = Number(order.paid_online) || 0;
                  const action = canSettle && isOpenBill(order.status) ? payLabel(order) : undefined;
                  const selected = selectedOrder?.name === order.name;
                  // Paid online leaves two steps: print the bill, then close it.
                  const printFirst =
                    Boolean(action) &&
                    !printOptional &&
                    String(order.invoice_printed) === '0' &&
                    prepaidFor(order).state === 'covered';

                  return (
                    <Card
                      key={order.name}
                      className={cn(
                        surfaceClass,
                        'overflow-hidden p-0 transition-shadow',
                        selected ? cn(accentBarClass, 'border-primary-tint-border bg-primary-tint') : 'hover:border-hair2 hover:shadow',
                      )}
                    >
                      <CardContent className="flex items-center p-0">
                        <button
                          type="button"
                          aria-current={selected ? 'true' : undefined}
                          className="flex min-h-[70px] min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-start"
                          onClick={() => openOrder(order)}
                        >
                          <span
                            className={cn(
                              'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg',
                              selected ? 'bg-card text-primary' : 'bg-muted text-muted-foreground',
                            )}
                            aria-hidden="true"
                          >
                            <TypeIcon type={order.order_type} />
                          </span>
                          <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="flex w-full items-start justify-between gap-2">
                            <span dir="auto" className="min-w-0 line-clamp-2 break-words text-base font-semibold text-foreground">
                              {billTitle(order)}
                            </span>
                            <span className="shrink-0 text-base font-semibold text-foreground tabular-nums">
                              {formatCurrency(billTotal(order))}
                            </span>
                          </span>
                          <span className="flex w-full flex-wrap items-center justify-between gap-1">
                            <span className="text-13 text-muted-foreground">
                              {orderTypeLabel(order.order_type)} · {cardTime(order, clockNow)}
                              {!isWalkIn(order) && (
                                <>
                                  {' · '}
                                  <bdi dir="ltr">{shortNumber(order.name)}</bdi>
                                </>
                              )}
                            </span>
                            <span className="ms-auto flex flex-wrap items-center gap-1">
                              {paid > 0 && <PaidOnlineBadge order={order} />}
                              {mergedBill && <Badge variant="info">{t('bill_merge.merged_bill')}</Badge>}
                              {splitBill && (
                                <Badge variant="info">
                                  {(order.split_total ?? 0) >= 2
                                    ? t('bill_split.split_indicator', {
                                        index: order.split_index ?? 0,
                                        total: order.split_total ?? 0,
                                      })
                                    : t('bill_split.split_bill')}
                                </Badge>
                              )}
                              {renderPrintWarning(order)}
                            </span>
                          </span>
                          {action === null && (
                            <span className="text-13 text-muted-foreground">{t('paid_online.refund_first')}</span>
                          )}
                          </span>
                        </button>
                        {actionColumn && (
                          <div className="me-3 w-28 shrink-0">
                            {action && (
                              <Button
                                variant="outline"
                                size="touch"
                                className="h-auto min-h-11 w-full whitespace-normal border-hair2 bg-card px-2 font-semibold text-foreground"
                                onClick={() => (printFirst ? handlePrintOrder(order) : openPayment(order))}
                                disabled={printFirst && isPrinting}
                              >
                                {printFirst ? t('payment.print_bill') : action}
                              </Button>
                            )}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
          {!orderLoading && !ordersError && !onePage && (
            <div className="flex shrink-0 items-center justify-center gap-x-4 border-t border-border bg-card p-2">
              <Button
                onClick={goToPreviousPage}
                disabled={pagination.currentPage === 1}
                variant="outline"
                size="touch"
              >
                {t('orders.pagination.previous')}
              </Button>
              <span className="text-sm text-muted-foreground">
                {t('orders.pagination.page', { number: pagination.currentPage.toString() })}
              </span>
              <Button onClick={goToNextPage} disabled={!pagination.hasNextPage} variant="outline" size="touch">
                {t('orders.pagination.next')}
              </Button>
            </div>
          )}
        </div>

        {/* Order details: part of the layout, so it never covers the bottom bar */}
        <div className="flex w-80 shrink-0 flex-col border-s border-border bg-card xl:w-96">
          {!selectedOrder ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center text-muted-foreground">
              <span className="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-muted" aria-hidden="true">
                <ReceiptText className="h-6 w-6 text-text-tertiary" />
              </span>
              <p className="text-base font-medium">{t('orders.choose_order')}</p>
            </div>
          ) : selectedOrderLoading ? (
            <div className="flex items-center justify-center h-full">
              <Spinner message={t('common.loading')} />
            </div>
          ) : selectedOrderError ? (
            <ErrorState
              title={t('orders.bill_load_failed')}
              description={t('orders.load_failed_help')}
              onRetry={() => selectOrder(selectedOrder)}
              className="p-page-x"
            />
          ) : (
            <>
              {/* Fixed Header */}
              <div className="border-b border-hair px-4 py-3 shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <h2 dir="auto" className="line-clamp-2 break-words text-lg font-semibold text-foreground">{orderTitle(selectedOrder)}</h2>
                    <p className="break-words text-13 text-muted-foreground">
                      <bdi dir="ltr">{selectedOrder.name}</bdi>
                      {selectedOrder.order_type && ` · ${orderTypeLabel(selectedOrder.order_type)}`}
                      {' · '}
                      {formatDateTime(selectedOrder.posting_date, selectedOrder.posting_time)}
                      {selectedOrder.restaurant_table && (
                        <>
                          {' · '}
                          <bdi>{selectedOrder.customer}</bdi>
                        </>
                      )}
                      {selectedOrder.waiter && (
                        <>
                          {' · '}
                          <bdi dir="ltr">{selectedOrder.waiter}</bdi>
                        </>
                      )}
                    </p>
                    {paidOnline > 0 && (
                      <div className="mt-1">
                        <PaidOnlineBadge order={selectedOrder} />
                      </div>
                    )}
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
                      showRemoveSent={canRemoveSent}
                      onRemoveSent={() => setShowRemoveSent(true)}
                      showCancel={canCancelInvoice}
                      onCancel={() => setCancelDialogOpen(true)}
                      blockedReason={paidOnline > 0 ? t('paid_online.action_blocked') : undefined}
                    />
                  )}
                </div>
                <OrderServiceActions
                  invoice={selectedOrder.name}
                  editable={editable}
                  onPay={editable && canSettle ? () => openPayment(selectedOrder) : undefined}
                />
                {(isSplitBill(selectedOrder) || isMergedBill(selectedOrder)) && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {isSplitBill(selectedOrder) ? (
                      <Badge variant="info">
                        {(selectedOrder.split_total ?? 0) >= 2
                          ? t('bill_split.split_indicator', {
                              index: selectedOrder.split_index ?? 0,
                              total: selectedOrder.split_total ?? 0,
                            })
                          : t('bill_split.split_bill')}
                      </Badge>
                    ) : null}
                    {isMergedBill(selectedOrder) ? <Badge variant="info">{t('bill_merge.merged_bill')}</Badge> : null}
                  </div>
                )}
              </div>
              {/* Cancel Order Dialog */}
              <Dialog open={cancelDialogOpen} onOpenChange={setCancelDialogOpen}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>
                      {t('orders.cancel_title', {
                        name: billTitle(selectedOrder),
                        amount: formatCurrency(billTotal(selectedOrder)),
                      })}
                    </DialogTitle>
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
                    <Button variant="outline" size="lg" onClick={() => setCancelDialogOpen(false)} disabled={cancelLoading}>
                      {t('orders.keep_order')}
                    </Button>
                    <DangerButton size="lg" onClick={handleCancelOrder} disabled={cancelLoading}>
                      {cancelLoading ? t('common.cancelling') : t('orders.cancel_order')}
                    </DangerButton>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              {/* Scrollable Content Area */}
              <div className="flex-1 min-h-0 overflow-y-auto p-4">
                {editable && <PaidOnlineNotice order={selectedOrder} />}

                <SplitGroupPanel invoiceName={selectedOrder.name} onOpenInvoice={openRelatedInvoice} />

                <MergedBillPanel order={selectedOrder} onOpenSecondary={openSecondaryInvoice} />

                {/* Order Items */}
                <div>
                  <SectionTitle icon={UtensilsCrossed} className="mb-1">{t('order.items_title')}</SectionTitle>
                  {shownItems.map((item) => {
                    const discountPercentage = item.rate < item.price_list_rate
                      ? Math.round(((item.price_list_rate - item.rate) / item.price_list_rate) * 100)
                      : null;
                    return (
                      <div key={item.name} className="flex min-h-11 items-center gap-3 border-b border-hair py-2">
                        <span className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md bg-muted px-1 text-13 font-semibold text-foreground tabular-nums">{item.qty}</span>
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                          <p dir="auto" className="text-sm font-medium text-foreground">{item.item_name}</p>
                          {discountPercentage !== null && (
                            <Badge variant="success" className="shrink-0">
                              -{discountPercentage}%
                            </Badge>
                          )}
                        </div>
                        <p className="shrink-0 text-sm font-semibold text-foreground tabular-nums">
                          {formatCurrency(item.amount)}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Total, then Print and Pay */}
              <div className="shrink-0 border-t border-hair2 bg-rail p-4">
                <div className="mb-2 space-y-1 text-sm">
                  {/* A merged bill's net covers only one of the two, so no subtotal there. */}
                  {!isMergedBill(selectedOrder) && selectedOrderTaxes.length > 0 && Number(selectedOrder.net_total) > 0 && (
                    <SummaryRow label={t('orders.subtotal')} amount={selectedOrder.net_total} />
                  )}
                  {selectedOrderTaxes.map((tax, index) => (
                    <SummaryRow key={index} label={tax.description} amount={tax.rate} />
                  ))}
                  {paidOnline > 0 && <SummaryRow label={t('paid_online.badge')} amount={paidOnline} deducted />}
                </div>
                <div className="mb-3 flex items-baseline justify-between gap-2 border-t border-hair2 pt-2">
                  <span className="text-base font-semibold text-foreground">
                    {owing
                      ? t('payment.total_to_pay')
                      : isMergedBill(selectedOrder)
                        ? t('bill_merge.combined_total')
                        : t('payment.total')}
                  </span>
                  <span className="whitespace-nowrap text-28 font-bold leading-none text-foreground tabular-nums">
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
                    size="xl"
                    className={cn('min-w-0 whitespace-normal bg-card px-4 leading-tight', !(editable && canSettle) && 'flex-1')}
                    onClick={() => handlePrintOrder()}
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
                    <Button size="xl" className="min-w-0 flex-1 whitespace-normal px-3 leading-tight" onClick={() => openPayment(selectedOrder)}>
                      {payLabel(selectedOrder)}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      {canRemoveSent && (
        <RemoveSentItemsDialog
          open={showRemoveSent}
          onOpenChange={setShowRemoveSent}
          items={shownItems}
          onRemove={handleReduceItemQty}
        />
      )}
      {selectedOrder && (
        <BillMergeDialog
          open={showMergeDialog}
          onOpenChange={setShowMergeDialog}
          invoiceName={selectedOrder.name}
          table={selectedOrder.restaurant_table}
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
      <Dialog open={refundNotice > 0} onOpenChange={(open) => !open && setRefundNotice(0)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('success.order_cancelled')}</DialogTitle>
            <DialogDescription>{t('paid_online.refund_task', { amount: formatCurrency(refundNotice) })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="lg" onClick={() => setRefundNotice(0)}>{t('common.ok')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
