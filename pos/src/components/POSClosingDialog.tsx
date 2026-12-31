import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  messageToPlainText,
  Button,
  buttonVariants,
  Spinner,
  cn,
  selectedClass,
} from '@ury/ui';
import { call, db, formatCurrency, shouldMaskAmounts } from '@ury/core';
import { t } from '../i18n';
import { usePOSStore } from '../store/pos-store';
import { useRootStore } from '../store/root-store';
import ClosingPaymentTable from './ClosingPaymentTable';
import ClosingPeople from './ClosingPeople';
import ClosingDifference from './ClosingDifference';
import ErrorState from './common/ErrorState';
import ChecklistGateDialog from './ChecklistGateDialog';
import { getChecklist } from '../lib/checklist-api';
import { canCloseOthersShifts, formatShiftStart } from '../lib/shift-access';
import {
  getOpenPosOpeningEntries,
  getSubCashierPosInvoices,
  getMainCashierPosInvoices,
  getUnpaidBillCount,
  getShiftPeople,
  createSubPosClosing,
  submitSubPosClosing,
  createPosClosingEntry,
  submitPosClosingEntry,
  type OpenPosOpeningEntry,
  type POSClosingInvoice,
  type POSClosingPayment,
  type ShiftPeople,
  type ClosingPaymentSummary,
} from '../lib/pos-closing-api';

interface POSClosingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Extension point for the CLOSING checklist gate (task E3). Called after
   * the cashier clears the Closing checklist (post successful POS close
   * submission), right before the dialog itself closes.
   */
  onClosingSubmitted?: () => void | Promise<void>;
  /** A manager opening this from a shift in the Sessions list. */
  openingEntryName?: string;
  /** False where the shift gate blocks Orders, so a link there would lead nowhere. */
  canViewOrders?: boolean;
}

interface OpeningBalanceDetail {
  mode_of_payment: string;
  opening_amount: number;
}

interface OpeningEntryDoc {
  name: string;
  balance_details?: OpeningBalanceDetail[];
}

/** The server's words when the profile blocks closing; an open bill may already be paid online. */
const SERVER_OPEN_BILLS = /Unpaid bills: (\d+)\. Settle or cancel them before closing\./;

const pad = (value: number) => String(value).padStart(2, '0');

/** Formats a Date as 'YYYY-MM-DD HH:mm:ss', matching the backend's expected format. */
function formatDateTime(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Fetches the Frappe server's current time via the whitelisted
 * `ury.ury.api.ury_server_time.get_server_time` endpoint, so the closing
 * period's end boundary is anchored to the same clock as `period_start_date`
 * (set server-side by POS Opening Entry). Falls back to the browser's local
 * clock if the call fails, so closing isn't blocked by an unrelated network
 * hiccup.
 *
 * The server returns `now_datetime().isoformat()`, e.g.
 * "2026-09-08T10:15:23.123456" -- already in the site's system timezone, no
 * client-side tz conversion needed. Microseconds are dropped before parsing
 * (mirrors pos_closing_entry.js) since `Date` parsing of
 * fractional seconds beyond milliseconds is inconsistent across browsers.
 */
async function getServerNow(): Promise<Date> {
  try {
    const response = await call.get<{ message: string }>(
      'ury.ury.api.ury_server_time.get_server_time'
    );
    const [datePart, timePartWithMicros] = response.message.split('T');
    const timePart = (timePartWithMicros || '00:00:00').split('.')[0];
    const parsed = new Date(`${datePart}T${timePart}`);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Unparseable server time: ${response.message}`);
    }
    return parsed;
  } catch (error) {
    console.error('Failed to fetch server time, falling back to local clock:', error);
    return new Date();
  }
}

/** Generic frappe-js-sdk fallbacks that carry no actionable detail. */
const GENERIC_ERROR_MESSAGES = new Set([
  'there was an error while updating the document.',
  'there was an error while creating the document.',
  'request failed with status code 500',
  'there was an error.',
  'internal server error',
]);

function readErrorProp(source: unknown, key: string): unknown {
  if (source && typeof source === 'object' && key in source) {
    return (source as Record<string, unknown>)[key];
  }
  return undefined;
}

/** Returns the substring after the first colon, or null when there is none. */
function detailAfterColon(text: string): string | null {
  const idx = text.indexOf(':');
  if (idx === -1) return null;
  return text.slice(idx + 1).trim() || null;
}

function combineWithFallback(fallback: string, detail: string): string {
  if (fallback && !detail.includes(fallback)) return `${fallback}: ${detail}`;
  return detail;
}

/**
 * Extracts a human-readable message from a Frappe API error. Frappe answers
 * errors in several shapes depending on where the exception was raised:
 * `_server_messages` (frappe.throw), `exception` / `exc` (uncaught exceptions
 * such as NegativeStockError, returned on HTTP 500 without _server_messages),
 * or a plain `message`. Each shape is checked on the error object directly
 * and on its axios `response.data` envelope. When a specific detail is found
 * it is prefixed with the fallback (e.g. "Failed to close POS: ..."), unless
 * the detail already contains it.
 */
function extractServerErrorMessage(error: unknown, fallback: string): string {
  const response = readErrorProp(error, 'response');
  const responseData =
    response && typeof response === 'object' ? readErrorProp(response, 'data') : undefined;
  const sources = [error, responseData];

  // a. _server_messages: JSON array of JSON-encoded { message: ... } entries.
  for (const source of sources) {
    const raw = readErrorProp(source, '_server_messages');
    if (typeof raw !== 'string') continue;
    try {
      const messages = JSON.parse(raw);
      const first = JSON.parse(messages[0]);
      if (first?.message) {
        return combineWithFallback(fallback, messageToPlainText(first.message as string));
      }
    } catch {
      // fall through to other extraction strategies
    }
  }

  // b. exception: "module.ClassName: human readable detail".
  for (const source of sources) {
    const raw = readErrorProp(source, 'exception');
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const detail = detailAfterColon(raw);
    if (detail) return combineWithFallback(fallback, messageToPlainText(detail));
  }

  // c. exc: JSON array or newline-separated traceback; use its last line.
  for (const source of sources) {
    const raw = readErrorProp(source, 'exc');
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let lastLine = raw;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        lastLine = String(parsed[parsed.length - 1]);
      }
    } catch {
      const lines = raw.trim().split('\n');
      lastLine = lines[lines.length - 1];
    }
    const detail = detailAfterColon(lastLine);
    if (detail) return combineWithFallback(fallback, messageToPlainText(detail));
  }

  // d. message: usable only when it isn't a generic SDK fallback string.
  for (const source of sources) {
    const raw = readErrorProp(source, 'message');
    if (typeof raw !== 'string' || !raw.trim()) continue;
    if (GENERIC_ERROR_MESSAGES.has(raw.trim().toLowerCase())) continue;
    return combineWithFallback(fallback, messageToPlainText(raw));
  }

  return fallback;
}

interface AggregatedTotals {
  grandTotal: number;
  netTotal: number;
  totalQty: number;
}

/**
 * Aggregates raw POS Invoice dicts into closing totals and per-mode expected
 * amounts. When `paymentsByMode` is provided (ERPNext v16 main-cashier path),
 * those payments are already pre-aggregated server-side by mode_of_payment
 * with change_amount already deducted, so they are summed verbatim. When it
 * is absent (sub-cashier path / legacy invoice-list shape), expected amounts
 * are accumulated per-invoice, subtracting the invoice's change_amount when
 * the payment account matches account_for_change_amount (mirroring
 * sub_pos_closing.js refresh_payments / set_form_data).
 */
function aggregateInvoices(invoices: POSClosingInvoice[], paymentsByMode?: POSClosingPayment[]): {
  totals: AggregatedTotals;
  expectedByMode: Record<string, number>;
} {
  const totals: AggregatedTotals = { grandTotal: 0, netTotal: 0, totalQty: 0 };
  const expectedByMode: Record<string, number> = {};

  invoices.forEach((invoice) => {
    totals.grandTotal += Number(invoice.grand_total) || 0;
    totals.netTotal += Number(invoice.net_total) || 0;
    totals.totalQty += Number(invoice.total_qty) || 0;

    if (!paymentsByMode) {
      (invoice.payments || []).forEach((payment) => {
        let amount = Number(payment.amount) || 0;
        if (payment.account === invoice.account_for_change_amount) {
          amount -= Number(invoice.change_amount) || 0;
        }
        expectedByMode[payment.mode_of_payment] =
          (expectedByMode[payment.mode_of_payment] || 0) + amount;
      });
    }
  });

  if (paymentsByMode) {
    paymentsByMode.forEach((payment) => {
      expectedByMode[payment.mode_of_payment] =
        (expectedByMode[payment.mode_of_payment] || 0) + (Number(payment.amount) || 0);
    });
  }

  return { totals, expectedByMode };
}

function buildRows(
  openingBalances: OpeningBalanceDetail[],
  expectedByMode: Record<string, number>
): ClosingPaymentSummary[] {
  const rows = new Map<string, ClosingPaymentSummary>();

  openingBalances.forEach((detail) => {
    const opening = Number(detail.opening_amount) || 0;
    rows.set(detail.mode_of_payment, {
      mode_of_payment: detail.mode_of_payment,
      opening_amount: opening,
      // Matches ERPNext Desk / Sub POS Closing: expected_amount =
      // opening_amount + sales_amount.
      expected_amount: opening,
      closing_amount: 0,
      difference: 0,
    });
  });

  Object.entries(expectedByMode).forEach(([mode, sales]) => {
    const existing = rows.get(mode);
    if (existing) {
      existing.expected_amount += sales;
    } else {
      rows.set(mode, {
        mode_of_payment: mode,
        opening_amount: 0,
        expected_amount: sales,
        closing_amount: 0,
        difference: 0,
      });
    }
  });

  return Array.from(rows.values());
}

const POSClosingDialog = ({
  open,
  onOpenChange,
  onClosingSubmitted,
  openingEntryName,
  canViewOrders = true,
}: POSClosingDialogProps) => {
  const { posProfile } = usePOSStore();
  const { user } = useRootStore();
  // Roles configured on the POS Profile do not see totals/expected amounts (display only).
  const maskAmounts = shouldMaskAmounts(user, posProfile);

  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openingEntry, setOpeningEntry] = useState<OpenPosOpeningEntry | null>(null);
  // Shifts this user may close: their own, and for a manager every open one.
  const [shifts, setShifts] = useState<OpenPosOpeningEntry[]>([]);
  const selectedShift = useRef<string | null>(openingEntryName ?? null);
  // Only the newest load may write, or one cashier's figures could land under another's name.
  const latestLoad = useRef(0);
  const [isSubCashier, setIsSubCashier] = useState(false);
  const [periodEndDate, setPeriodEndDate] = useState<Date>(new Date());
  const [invoiceCount, setInvoiceCount] = useState(0);
  // null: the count could not be read, which is not the same as none.
  const [unpaidCount, setUnpaidCount] = useState<number | null>(0);
  // null: could not be read; closing goes on without it.
  const [people, setPeople] = useState<ShiftPeople | null>(null);
  const [totals, setTotals] = useState<AggregatedTotals>({ grandTotal: 0, netTotal: 0, totalQty: 0 });
  const [rows, setRows] = useState<ClosingPaymentSummary[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Set once the close submission (Sub POS Closing / POS Closing Entry) has
  // succeeded. Per plan decision D8, the Closing checklist gate hangs off
  // this success -- not off validatePOSClose() -- so it renders in place of
  // the closing form until the cashier clears it.
  const [showClosingChecklist, setShowClosingChecklist] = useState(false);
  // True when the Closing checklist gate fired BEFORE the close submission.
  // The grillax validations reject POS Closing Entry creation while
  // role-based Closing goals are pending, so in this mode completing the
  // checklist must resume the close submission (and the post-close skip
  // hatch must not render -- the checklist is not optional here).
  const [preCloseGate, setPreCloseGate] = useState(false);
  // Modes the cashier has explicitly entered a closing amount for (Fix 2:
  // a blank input must not silently count as "reviewed and zero").
  const [touchedModes, setTouchedModes] = useState<Set<string>>(new Set());
  // Modes whose box was emptied again: not counted, although it was typed in once.
  const [emptiedModes, setEmptiedModes] = useState<Set<string>>(new Set());
  // Tracks a create-but-not-yet-submitted Sub POS Closing / POS Closing
  // Entry doc name so a retry after a failed submit re-submits the same
  // doc instead of creating a duplicate draft (Fix 3). Cleared only on
  // final success or explicit cancel/dismiss of the dialog.
  const [pendingCloseDoc, setPendingCloseDoc] = useState<{
    name: string;
    kind: 'sub' | 'main';
  } | null>(null);
  // Lightweight "Are you sure?" step before the irreversible submit call
  // actually fires (Fix 6).
  const [showConfirm, setShowConfirm] = useState(false);

  // Returns the number of bills read. `keepCounts` leaves the typed amounts alone.
  const loadClosingDetails = useCallback(async (keepCounts = false) => {
    if (!posProfile || !user) return;

    const load = ++latestLoad.current;
    const isStale = () => load !== latestLoad.current;
    setIsLoading(true);
    setLoadError(null);
    setSubmitError(null);

    try {
      const openEntries = await getOpenPosOpeningEntries(posProfile.name);
      if (isStale()) return;
      const closable = canCloseOthersShifts(user)
        ? openEntries
        : openEntries.filter((entry) => entry.user === user.name);
      setShifts(closable);
      // Once a shift is chosen, never fall back to another one.
      // With only one open shift there is nothing to choose.
      const shift = selectedShift.current
        ? closable.find((entry) => entry.name === selectedShift.current)
        : (closable.find((entry) => entry.user === user.name) ??
          (closable.length === 1 ? closable[0] : undefined));

      if (!shift) {
        setOpeningEntry(null);
        setRows([]);
        // A manager with no shift of their own picks one of several.
        if (selectedShift.current || closable.length === 0) {
          setLoadError(t('pos_closing.no_open_entry'));
        }
        return;
      }
      selectedShift.current = shift.name;
      setOpeningEntry(shift);

      // Multi-cashier mode + the shift's cashier is not the POS Profile's main
      // cashier => this session closes via Sub POS Closing.
      //
      // Fix 4: do NOT trust the cached posProfile.owner from the store for
      // this decision. `ury.ury_pos.api.getPosProfile` (already whitelisted,
      // already used elsewhere -- see lib/pos-profile-api.ts) is the
      // authoritative source: it derives `owner` from the POS Profile's
      // `applicable_for_users` child table row with `custom_main_cashier`
      // set, which is the same signal the Opening flow's
      // `_get_main_cashier_status` helper uses. Calling it fresh here (it
      // takes no args and resolves the profile from the user's own branch,
      // same as the store's cached copy) avoids relying on a POS Profile
      // snapshot that may have been cached in sessionStorage since session
      // start and could be stale if main-cashier assignment changed since.
      let subCashier = false;
      if (posProfile.multiple_cashier === 1) {
        try {
          const profileStatus = await call.get<{
            message: { owner: string; multiple_cashier: number };
          }>('ury.ury_pos.api.getPosProfile');
          subCashier = profileStatus.message.multiple_cashier === 1
            && profileStatus.message.owner !== shift.user;
        } catch (statusError) {
          console.error('Failed to resolve main-cashier status, falling back to cached profile:', statusError);
          subCashier = posProfile.owner !== shift.user;
        }
      }
      if (isStale()) return;
      setIsSubCashier(subCashier);
      // Only a warning, so closing goes on if it fails; the server does any blocking.
      const openBills = subCashier
        ? 0
        : await getUnpaidBillCount(posProfile.name, shift.period_start_date).catch(() => null);
      if (isStale()) return;
      setUnpaidCount(openBills);

      const now = await getServerNow();
      setPeriodEndDate(now);
      const end = formatDateTime(now);

      const [invoiceResult, openingDoc, shiftPeople] = await Promise.all([
        subCashier
          ? getSubCashierPosInvoices(shift.period_start_date, end, posProfile.name, shift.user)
          : getMainCashierPosInvoices(shift.period_start_date, end, posProfile.name, shift.user),
        db.getDoc<OpeningEntryDoc>('POS Opening Entry', shift.name),
        getShiftPeople(shift.name).catch(() => null),
      ]);
      if (isStale()) return;

      const invoices = Array.isArray(invoiceResult) ? invoiceResult : (invoiceResult?.invoices || []);
      const payments = Array.isArray(invoiceResult) ? undefined : invoiceResult?.payments;
      setInvoiceCount(invoices.length);
      setPeople(shiftPeople ?? null);
      const { totals: aggregatedTotals, expectedByMode } = aggregateInvoices(invoices, payments);
      setTotals(aggregatedTotals);
      const fresh = buildRows(openingDoc?.balance_details ?? [], expectedByMode);
      setRows((prev) =>
        keepCounts
          ? fresh.map((row) => ({
              ...row,
              closing_amount:
                prev.find((old) => old.mode_of_payment === row.mode_of_payment)?.closing_amount ??
                row.closing_amount,
            }))
          : fresh
      );
      if (!keepCounts) {
        setTouchedModes(new Set());
        setEmptiedModes(new Set());
      }
      return invoices.length;
    } catch (error) {
      if (isStale()) return;
      console.error('Failed to load POS closing details:', error);
      setLoadError(extractServerErrorMessage(error, t('pos_closing.load_failed')));
    } finally {
      if (!isStale()) setIsLoading(false);
    }
  }, [posProfile, user]);

  const handleSelectShift = (name: string) => {
    if (isSubmitting || name === selectedShift.current) return;
    selectedShift.current = name;
    // Nothing counted or drafted for one cashier carries over to another.
    setOpeningEntry(null);
    setRows([]);
    setTouchedModes(new Set());
    setEmptiedModes(new Set());
    setPendingCloseDoc(null);
    setShowConfirm(false);
    setPreCloseGate(false);
    void loadClosingDetails();
  };

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    loadClosingDetails();
  }, [open, loadClosingDetails]);

  const handleRowChange = (modeOfPayment: string, closingAmount: number, emptied: boolean) => {
    setEmptiedModes((prev) => {
      const next = new Set(prev);
      if (emptied) next.add(modeOfPayment);
      else next.delete(modeOfPayment);
      return next;
    });
    setRows((prev) =>
      prev.map((row) =>
        row.mode_of_payment === modeOfPayment ? { ...row, closing_amount: closingAmount } : row
      )
    );
    setTouchedModes((prev) => {
      if (prev.has(modeOfPayment)) return prev;
      const next = new Set(prev);
      next.add(modeOfPayment);
      return next;
    });
  };

  const handleOpenChange = (next: boolean) => {
    if (isSubmitting) return;
    if (!next) {
      // Explicit cancel/dismiss (Fix 3): a create-but-not-submitted draft
      // is intentionally left as-is server-side, but we stop tracking it
      // here since the user is walking away from this attempt.
      setPendingCloseDoc(null);
      setShowConfirm(false);
      setPreCloseGate(false);
      selectedShift.current = openingEntryName ?? null;
    }
    onOpenChange(next);
  };

  const handleRequestSubmit = () => {
    setShowConfirm(true);
  };

  const handleConfirmSubmit = async () => {
    if (!openingEntry || !posProfile || !user) return;

    // Gate on the Closing checklist BEFORE creating the closing doc: the
    // role-based Dependent Checklist validations (grillax port) throw on
    // POS Closing Entry creation while pending goals have no Quality
    // Review, so collecting the checklist first is the only UI path that
    // lets the cashier actually clear the block.
    if (posProfile.name) {
      try {
        const { logStatus } = await getChecklist(posProfile.name, 'Closing');
        if (logStatus !== 'Complete') {
          setPreCloseGate(true);
          setShowClosingChecklist(true);
          return;
        }
      } catch (error) {
        console.error('Failed to check closing checklist status:', error);
        setPreCloseGate(true);
        setShowClosingChecklist(true);
        return;
      }
    }

    setShowConfirm(false);
    setIsSubmitting(true);
    setSubmitError(null);

    const paymentReconciliation = rows.map((row) => ({
      mode_of_payment: row.mode_of_payment,
      opening_amount: row.opening_amount,
      expected_amount: row.expected_amount,
      closing_amount: row.closing_amount,
      // Positive = overage, negative = shortage. Must match the display
      // convention in ClosingPaymentTable (Fix 1).
      difference: row.closing_amount - row.expected_amount,
    }));

    // Fix 3: if a previous attempt already created the draft doc but the
    // submit call then failed, reuse that doc instead of creating another
    // draft on retry.
    const kind: 'sub' | 'main' = pendingCloseDoc?.kind ?? (isSubCashier ? 'sub' : 'main');

    try {
      let docName = pendingCloseDoc?.name;

      if (!docName) {
        if (kind === 'sub') {
          const doc = await createSubPosClosing({
            pos_profile: posProfile.name,
            pos_opening_entry: openingEntry.name,
            user: openingEntry.user,
            period_start_date: openingEntry.period_start_date,
            period_end_date: formatDateTime(periodEndDate),
            payment_reconciliation: paymentReconciliation,
            grand_total: totals.grandTotal,
            net_total: totals.netTotal,
            total_quantity: totals.totalQty,
          });
          docName = doc.name;
        } else {
          const doc = await createPosClosingEntry({
            pos_profile: posProfile.name,
            pos_opening_entry: openingEntry.name,
            user: openingEntry.user,
            company: posProfile.company,
            period_start_date: openingEntry.period_start_date,
            period_end_date: formatDateTime(periodEndDate),
            posting_date: formatDate(periodEndDate),
            posting_time: formatTime(periodEndDate),
            payment_reconciliation: paymentReconciliation,
            grand_total: totals.grandTotal,
            net_total: totals.netTotal,
            total_quantity: totals.totalQty,
          });
          docName = doc.name;
        }
        // Persist immediately -- if the submit call below throws, a retry
        // must skip straight to submitting this doc rather than creating
        // a second draft.
        setPendingCloseDoc({ name: docName, kind });
      }

      if (kind === 'sub') {
        await submitSubPosClosing(docName);
      } else {
        await submitPosClosingEntry(docName);
      }

      // Final success -- stop tracking the draft.
      setPendingCloseDoc(null);

      // Close submission succeeded -- gate on the Closing checklist before
      // notifying the parent and dismissing the dialog.
      if (posProfile?.name) {
        try {
          const { logStatus } = await getChecklist(posProfile.name, 'Closing');
          if (logStatus !== 'Complete') {
            setShowClosingChecklist(true);
          } else {
            await onClosingSubmitted?.();
            onOpenChange(false);
          }
        } catch (error) {
          console.error('Failed to check closing checklist status:', error);
          setShowClosingChecklist(true);
        }
      } else {
        await onClosingSubmitted?.();
        onOpenChange(false);
      }
    } catch (error) {
      console.error('Failed to submit POS closing:', error);
      // A bill paid after the figures were read is not in the saved draft, so that
      // draft can never be submitted: drop it and show the new totals.
      const count = await loadClosingDetails(true);
      if (count !== undefined && count !== invoiceCount) setPendingCloseDoc(null);
      setSubmitError(
        extractServerErrorMessage(error, t('pos_closing.submit_failed')).replace(
          SERVER_OPEN_BILLS,
          (_match, count) => t('pos_closing.open_bills', { count })
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClosingChecklistComplete = async () => {
    setShowClosingChecklist(false);
    await onClosingSubmitted?.();
    onOpenChange(false);
  };

  // Pre-close gate: the close submission hasn't fired yet, so finishing the
  // checklist resumes it instead of dismissing the dialog.
  const handlePreCloseChecklistComplete = () => {
    setShowClosingChecklist(false);
    setPreCloseGate(false);
    void handleConfirmSubmit();
  };

  // Fix 5: the underlying POS Closing doc is already submitted by the time
  // the checklist gate renders -- completing the checklist itself is just
  // post-close housekeeping, so give the cashier a way out instead of
  // trapping them if they can't finish it right now.
  const handleSkipClosingChecklist = async () => {
    setShowClosingChecklist(false);
    await onClosingSubmitted?.();
    onOpenChange(false);
  };

  const hasRows = useMemo(() => rows.length > 0, [rows]);
  const cashierName = (entry: OpenPosOpeningEntry) =>
    entry.user === user?.name ? user.full_name || entry.user : entry.full_name || entry.user;
  // Named before closing, which cannot be undone. Names only, so masked amounts stay hidden.
  const uncountedRows = rows.filter(
    (row) => !touchedModes.has(row.mode_of_payment) || emptiedModes.has(row.mode_of_payment)
  );
  // The shift stays its cashier's; the closing keeps who counted it.
  const countedBy =
    openingEntry && user && openingEntry.user !== user.name
      ? t('pos_closing.counted_by', { name: user.full_name || user.name })
      : null;
  const showShiftPicker = shifts.length > 1;

  if (showClosingChecklist && posProfile?.name) {
    return (
      <>
        <ChecklistGateDialog
          posProfile={posProfile.name}
          checklistType="Closing"
          onComplete={
            preCloseGate ? handlePreCloseChecklistComplete : handleClosingChecklistComplete
          }
        />
        {/*
          Fix 5: the POS Closing doc is already submitted at this point --
          ChecklistGateDialog is otherwise a non-dismissible full-screen
          overlay (z-50) with no way out except finishing every mandatory
          item. Render an escape hatch above it so the cashier isn't
          stranded if they can't complete the checklist right now. Not
          rendered for the pre-close gate: there the checklist is the
          hard precondition for creating the closing doc at all.
        */}
        {!preCloseGate && (
          <div className="fixed inset-x-0 bottom-6 z-[60] flex justify-center px-4">
            <div className="flex flex-wrap items-center justify-center gap-3 rounded-lg border border-border bg-card px-4 py-3 shadow-xl">
              <p className="text-sm text-foreground">{t('pos_closing.checklist_skip_hint')}</p>
              <Button variant="outline" size="lg" onClick={handleSkipClosingChecklist}>
                {t('pos_closing.checklist_skip')}
              </Button>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        variant="xlarge"
        size="4xl"
        onClose={() => handleOpenChange(false)}
        className="flex max-h-[90vh] flex-col"
      >
        <DialogHeader className="pb-3">
          <DialogTitle>{t('pos_closing.title')}</DialogTitle>
          {openingEntry && (
            <DialogDescription data-testid="closing-shift-owner" className="text-base text-foreground">
              {t('pos_closing.since', {
                cashier: cashierName(openingEntry),
                time: formatShiftStart(openingEntry.period_start_date),
              })}
            </DialogDescription>
          )}
          {countedBy && <p data-testid="closing-counted-by" className="text-sm text-muted-foreground">{countedBy}</p>}
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
          {showShiftPicker && (
            <fieldset className="mb-3">
              <legend className="mb-2 text-sm font-medium text-foreground">
                {t('pos_closing.choose_shift')}
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {shifts.map((entry) => (
                  <Button
                    key={entry.name}
                    variant="outline"
                    size="lg"
                    aria-pressed={entry.name === openingEntry?.name}
                    disabled={isSubmitting}
                    onClick={() => handleSelectShift(entry.name)}
                    className={cn(
                      'h-auto min-h-12 min-w-0 flex-col items-start gap-1 whitespace-normal py-2 text-start',
                      entry.name === openingEntry?.name &&
                        cn(selectedClass, 'hover:border-primary hover:bg-primary-tint hover:text-primary'),
                    )}
                  >
                    <span dir="auto" className="w-full break-all">
                      {cashierName(entry)}
                    </span>
                    <bdi className="text-sm text-muted-foreground">{formatShiftStart(entry.period_start_date)}</bdi>
                  </Button>
                ))}
              </div>
            </fieldset>
          )}

          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <Spinner message={t('pos_closing.loading')} />
            </div>
          ) : loadError ? (
            <ErrorState
              title={t('pos_closing.load_failed')}
              description={loadError}
              onRetry={() => void loadClosingDetails()}
            />
          ) : openingEntry ? (
            <>
              {/* Above the counts, so it is seen before counting. */}
              {unpaidCount !== 0 && (
                <div
                  role="status"
                  className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning bg-warning-tint px-3 py-1"
                >
                  <p className="text-sm font-medium text-foreground">
                    {unpaidCount === null
                      ? t('pos_closing.open_bills_unknown')
                      : t('pos_closing.open_bills', { count: unpaidCount })}
                  </p>
                  {canViewOrders && (
                    <Link
                      to="/orders"
                      onClick={() => handleOpenChange(false)}
                      className={buttonVariants({ variant: 'outline', size: 'touch' })}
                    >
                      {t('pos_closing.view_open_bills')}
                    </Link>
                  )}
                </div>
              )}

              {hasRows ? (
                <ClosingPaymentTable
                  rows={rows}
                  touchedModes={touchedModes}
                  emptiedModes={emptiedModes}
                  onChange={handleRowChange}
                  hideExpected={maskAmounts}
                />
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  {t('pos_closing.no_invoices')}
                </p>
              )}

              <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
                {[
                  ...(maskAmounts
                    ? []
                    : [
                        [t('pos_closing.grand_total'), formatCurrency(totals.grandTotal)],
                        [t('pos_closing.net_total'), formatCurrency(totals.netTotal)],
                        ...((people?.owed ?? 0) > 0
                          ? [[t('pos_closing.still_owed'), formatCurrency(people?.owed ?? 0)]]
                          : []),
                      ]),
                  [t('pos_closing.total_qty'), totals.totalQty],
                  [t('pos_closing.total_invoices'), invoiceCount],
                ].map(([label, value]) => (
                  <div key={label} className="flex gap-1">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-medium text-foreground">{value}</dd>
                  </div>
                ))}
              </dl>
              <ClosingPeople people={people} hideAmounts={maskAmounts} />
            </>
          ) : null}
        </div>

        {submitError && (
          <p role="alert" className="px-6 pb-2 text-sm font-medium text-destructive break-words">
            {submitError}
          </p>
        )}

        <DialogFooter className="border-t border-border px-4 py-3">
          <Button
            variant="outline"
            size="lg"
            onClick={() => handleOpenChange(false)}
            disabled={isSubmitting}
          >
            {t('common.cancel')}
          </Button>
          <Button
            // Solid only once every method has a count.
            variant={uncountedRows.length > 0 ? 'outline' : 'default'}
            size="lg"
            onClick={handleRequestSubmit}
            disabled={isSubmitting || isLoading || !!loadError || !openingEntry || !hasRows}
          >
            {isSubmitting ? t('pos_closing.submitting') : t('pos_closing.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>

      {showConfirm && openingEntry && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 px-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg bg-card shadow-xl">
            <div className="min-h-0 overflow-y-auto p-4">
              <h3 className="text-lg font-semibold text-foreground">
                {t('pos_closing.confirm_title')}
              </h3>
              <p className="mt-1 text-base text-foreground">
                {t('pos_closing.since', {
                  cashier: cashierName(openingEntry),
                  time: formatShiftStart(openingEntry.period_start_date),
                })}
              </p>
              {countedBy && <p className="text-sm text-muted-foreground">{countedBy}</p>}
              <table data-testid="closing-review" className="mt-3 w-full border-collapse text-sm tabular-nums">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="py-2 text-start font-medium">{t('pos_closing.payment_mode')}</th>
                    <th className="py-2 ps-2 text-end font-medium">{t('pos_closing.closing')}</th>
                    {!maskAmounts && (
                      <>
                        <th className="py-2 ps-2 text-end font-medium">{t('pos_closing.expected')}</th>
                        <th className="py-2 ps-2 text-end font-medium">{t('pos_closing.difference')}</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.mode_of_payment} className="border-b border-border">
                      <td className="py-2 text-foreground">{row.mode_of_payment}</td>
                      <td className="py-2 ps-2 text-end font-semibold text-foreground">
                        {uncountedRows.includes(row) ? (
                          t('pos_closing.saved_as_zero')
                        ) : (
                          <span className="whitespace-nowrap">{formatCurrency(row.closing_amount)}</span>
                        )}
                      </td>
                      {!maskAmounts && (
                        <>
                          <td className="whitespace-nowrap py-2 ps-2 text-end text-muted-foreground">
                            {formatCurrency(row.expected_amount)}
                          </td>
                          <td className="py-2 ps-2 text-end font-medium">
                            <ClosingDifference difference={row.closing_amount - row.expected_amount} />
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-3 text-sm text-muted-foreground">{t('pos_closing.confirm_message')}</p>
            </div>
            <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
              <Button
                variant="outline"
                size="lg"
                onClick={() => setShowConfirm(false)}
                disabled={isSubmitting}
              >
                {t('pos_closing.confirm_back')}
              </Button>
              <Button variant="destructive" size="lg" onClick={handleConfirmSubmit} disabled={isSubmitting}>
                {isSubmitting ? t('pos_closing.submitting') : t('pos_closing.confirm_submit')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
};

export default POSClosingDialog;
