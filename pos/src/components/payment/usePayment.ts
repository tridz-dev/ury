import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { call, parseFrappeError, isServerAnswer } from '@ury/core';
import { usePOSStore } from '../../store/pos-store';
import { useRootStore } from '../../store/root-store';
import { DEFAULT_PAYMENT_MODE } from '../../data/order-types';
import { t } from '../../i18n';
import { resolvePrintFormat } from '../../lib/invoice-api';
import type { PaymentTotals } from '../../lib/payment-api';
import { getRegisteredPaymentPanels } from '../../lib/payment-panels';
import { loyaltyConfig } from '../../lib/pos-loyalty-api';
import { mayTakePayment } from '../../lib/may-take-payment';
import { prepaidOf, readTotals, roundMoney, savedDiscountFields } from '../../lib/prepaid';
import { printOrder } from '../../lib/print';
import { amountText, savedDiscount, type Bill, type Discount } from './bill';

/** A second tap must not land on a button that has just changed: Save and pay or Print bill into Pay, or Pay into another amount. */
const DOUBLE_TAP_MS = 600;
/** After this the page says that it is still working: a busy server can take most of a minute to answer. */
const SLOW_MS = 8000;

const ORDER_API = 'ury.ury.doctype.ury_order.ury_order';

export interface PaymentResult {
  /** What the bill asked the cashier to collect. */
  paid: number;
  change: number;
  closedOnline: boolean;
  /**
   * The answer was lost or refused and the bill is closed with the rows this till sent. Another till can send the
   * same rows, so nobody may hand out change on this.
   */
  unconfirmed?: boolean;
}

interface PaymentRow {
  mode_of_payment: string;
  amount: number;
}

interface Options {
  bill: Bill;
  /** Opened by a tap in the POS, not by its address: the button tapped may have been where Pay is now. */
  openedByTap: boolean;
  /** Reads the bill again, or resolves to null when that fails. The page says so when it is no longer open. */
  refreshBill: () => Promise<Bill | null>;
  onPaid: (result: PaymentResult) => void;
}

/** Another request held the bill too long. The server undid this one, so it is safe to try again. */
const isServerBusy = (err: unknown) => {
  const { exc_type, exception, message, _server_messages } = (err ?? {}) as Record<string, unknown>;
  return /Query(Timeout|Deadlock)Error|Lock wait timeout|Deadlock found/i.test(
    [exc_type, exception, message, _server_messages].join(' ')
  );
};

/** The request did not come back: the server may or may not have run it. */
const isNoAnswer = (err: unknown) =>
  typeof (err as { httpStatus?: unknown } | null)?.httpStatus === 'number' && !isServerAnswer(err) && !isServerBusy(err);

const totalsFailure = (err: unknown) => {
  if (isServerBusy(err)) return t('errors.server_busy');
  return isNoAnswer(err) ? t('errors.no_connection') : parseFrappeError(err, t('payment.total_load_failed'));
};

/** The server marks a payment made online with this in front of its reference. */
const ONLINE_REFERENCE = 'urysquare:';

/** Whether a closed bill holds the payment sent before. Two merged bills share it, so each may hold less. */
const holdsPayment = (bill: Bill, sent: PaymentRow[]) =>
  bill.docstatus === 1 &&
  sent.every(({ mode_of_payment, amount }) => {
    // What was paid online is on the bill too, and can have the same method.
    const taken = (bill.payments ?? []).filter(
      (row) => row.mode_of_payment === mode_of_payment && !row.reference_no?.startsWith(ONLINE_REFERENCE)
    );
    const held = roundMoney(taken.reduce((sum, row) => sum + row.amount, 0));
    return bill.custom_merged_pos_invoice ? held <= amount : held === amount;
  });

const toNumber = (value: string | undefined) => {
  const amount = parseFloat(value ?? '');
  return amount > 0 ? amount : 0;
};

/** Everything the payment page knows and does: totals, what the cashier entered, printing and the payment itself. */
export function usePayment({ bill, openedByTap, refreshBill, onPaid }: Options) {
  const user = useRootStore((state) => state.user);
  const { paymentModes, fetchPaymentModes, posProfile, currency } = usePOSStore();
  const profileName = posProfile?.name || '';
  const cashier = posProfile?.cashier || '';
  const table = bill.restaurant_table || null;
  const mayBill = mayTakePayment(user, posProfile);
  const invoice = bill.name;

  // Printing
  const printOptional =
    Number(posProfile?.enable_payment_without_printing) === 1 ||
    Number(posProfile?.custom_enable_payment_without_printing) === 1;
  const [printWithPayment, setPrintWithPayment] = useState(printOptional);
  const [printFailed, setPrintFailed] = useState(false);
  const [printed, setPrinted] = useState(false);
  const [slow, setSlow] = useState(false);
  /** What is to be paid according to the printed bill; null when there is none. */
  const [paperTotal, setPaperTotal] = useState<number | null>(null);
  /** What is to be paid on the saved bill, which is what a print shows: without a discount entered here. */
  const savedTotal = useRef<number | null>(null);
  const mustPrintFirst = !printOptional && String(bill.invoice_printed) === '0';

  // Totals: always the server's figures, so the amount collected is the amount on the saved bill.
  const [discount, setDiscount] = useState<Discount>(() => savedDiscount(bill));
  const [totals, setTotals] = useState<PaymentTotals | null>(null);
  const [loadingTotals, setLoadingTotals] = useState(true);
  const [version, setVersion] = useState(0);
  const reloadTotals = () => setVersion((v) => v + 1);
  // Money was already received online: the bill keeps the discount it has.
  const [paidOnBill, setPaidOnBill] = useState(false);
  const lastPaidOnline = useRef<number | null>(null);
  // The discount the server last accepted: a later failure to read the totals is then not about the discount.
  const acceptedDiscount = useRef<string | null>(null);

  // Loyalty and the payment panels of other apps. One that put a discount on the draft owns the bill's discount.
  const [panels] = useState(getRegisteredPaymentPanels);
  const [loyalty] = useState(() => loyaltyConfig());
  const [panelDiscount, setPanelDiscount] = useState(0);
  const [loyaltyDiscount, setLoyaltyDiscount] = useState(false);
  const [loyaltyActive, setLoyaltyActive] = useState(false);
  const [reloadingBill, setReloadingBill] = useState(false);
  const [customer, setCustomer] = useState(bill.customer);
  const [panelPayload, setPanelPayload] = useState<Record<string, unknown>>({});
  const panelOwnsDiscount = panelDiscount > 0;

  // What the cashier entered
  const [chosenMode, setChosenMode] = useState<string | null>(null);
  /** null: not typed, so it follows the amount due. */
  const [cashReceived, setCashReceived] = useState<string | null>(null);
  const [split, setSplit] = useState(false);
  const [splitAmounts, setSplitAmounts] = useState<Record<string, string>>({});

  const [working, setWorking] = useState<'pay' | 'print' | null>(null);
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  /** Money arrived online between opening the bill and Pay. */
  const [justPaidOnline, setJustPaidOnline] = useState(false);

  useEffect(() => {
    fetchPaymentModes();
  }, [fetchPaymentModes]);

  // Without a discount the type does not change the total.
  const discountType = discount.value === null ? 'percentage' : discount.type;
  const discountKey = `${discountType}:${discount.value}`;
  const savedFields = savedDiscountFields(savedDiscount(bill), posProfile?.enable_discount === 1);
  const discountUnsaved = !paidOnBill && !panelOwnsDiscount && discountKeyOf(savedDiscount(bill)) !== discountKey;
  const totalsParams = {
    invoice,
    pos_profile: profileName,
    table,
    ...(panelOwnsDiscount ? { additionalDiscount: null } : paidOnBill ? savedFields : { additionalDiscount: discount.value, discountType }),
  };

  useEffect(() => {
    let cancelled = false;
    setLoadingTotals(true);
    readTotals(totalsParams)
      .then((result) => {
        if (cancelled) return;
        if (result.paid_online > 0 !== paidOnBill) {
          // Read again with the discount the bill will be closed with.
          setPaidOnBill(result.paid_online > 0);
          return;
        }
        if (lastPaidOnline.current !== null && lastPaidOnline.current !== result.paid_online) {
          // Typed for another amount
          setCashReceived(null);
          setSplitAmounts({});
        }
        lastPaidOnline.current = result.paid_online;
        acceptedDiscount.current = discountKey;
        if (!discountUnsaved) {
          savedTotal.current = result.payable;
          if (String(bill.invoice_printed) !== '0') setPaperTotal((paper) => paper ?? result.payable);
        }
        setTotals(result);
        setLoadingTotals(false);
      })
      .catch(async (err) => {
        if (cancelled) return;
        const message = totalsFailure(err);
        if (discount.value !== null && !paidOnBill && acceptedDiscount.current !== discountKey) {
          // The server refused the discount: go back to the full bill.
          setError(message);
          setDiscount({ type: discount.type, value: null });
          return;
        }
        // It may have been closed on another screen.
        const open = await stillOpen();
        if (cancelled || !open) return;
        setError(message);
        setTotals(null);
        setLoadingTotals(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice, profileName, table, discount.value, discountType, panelOwnsDiscount, paidOnBill, version]);

  const prepaid = totals ? prepaidOf(totals) : null;
  const isPrepaid = paidOnBill || (prepaid !== null && prepaid.state !== 'none');
  const nothingToCollect = prepaid?.state === 'covered';
  const due = prepaid?.toCollect ?? 0;
  // Points or a discount cover all of it.
  const nothingDue = prepaid?.state === 'none' && due === 0;

  const mode =
    chosenMode && paymentModes.includes(chosenMode)
      ? chosenMode
      : paymentModes.includes(DEFAULT_PAYMENT_MODE)
        ? DEFAULT_PAYMENT_MODE
        : paymentModes[0];
  const isCash = mode === DEFAULT_PAYMENT_MODE;

  const entries = split
    ? paymentModes.map((id) => ({ mode_of_payment: id, amount: toNumber(splitAmounts[id]) }))
    : mode
      ? [{ mode_of_payment: mode, amount: isCash && cashReceived !== null ? toNumber(cashReceived) : due }]
      : [];
  const rows: PaymentRow[] = nothingToCollect
    ? []
    : nothingDue
      ? // ERPNext needs a payment line on every bill, also when there is nothing to pay.
        mode
        ? [{ mode_of_payment: mode, amount: 0 }]
        : []
      : entries.filter((row) => row.amount > 0);
  const entered = roundMoney(rows.reduce((sum, row) => sum + row.amount, 0));
  const remaining = Math.max(0, roundMoney(due - entered));
  // Change is given from cash only: the other methods together cannot take more than what is due.
  const notCash = rows.reduce((sum, row) => (row.mode_of_payment === DEFAULT_PAYMENT_MODE ? sum : sum + row.amount), 0);
  const overWithoutCash = Math.max(0, roundMoney(notCash - due));
  const change = overWithoutCash > 0 ? 0 : Math.max(0, roundMoney(entered - due));

  const loyaltyOpen = loyaltyActive && !isPrepaid;
  const settled = totals !== null && !loadingTotals && !reloadingBill && working === null;
  const canPay =
    settled &&
    mayBill &&
    !mustPrintFirst &&
    prepaid?.state !== 'over' &&
    !loyaltyOpen &&
    (nothingToCollect || (rows.length > 0 && remaining === 0 && overWithoutCash === 0));

  const restHere = (id: string) =>
    setSplitAmounts((amounts) => {
      const others = paymentModes.reduce((sum, other) => (other === id ? sum : sum + toNumber(amounts[other])), 0);
      const rest = Math.max(0, roundMoney(due - others));
      return { ...amounts, [id]: amountText(rest) };
    });

  const chooseMode = (id: string) => {
    setChosenMode(id);
    setCashReceived(null);
  };

  const applyDiscount = (next: Discount) => {
    setError(null);
    setDiscount(next);
  };

  const handlePanelDiscount = ({ amount }: { amount: number }) => {
    setPanelDiscount(amount > 0 ? amount : 0);
    if (amount > 0) setDiscount((current) => ({ type: current.type, value: null }));
    reloadTotals(); // the panel changed the draft on the server
  };

  // Points were applied or removed on the server: re-read the draft's discount before payment can go ahead,
  // so make_invoice never resends a discount the bill no longer has.
  const handleLoyaltyDiscount = async (amount: number) => {
    setReloadingBill(true);
    try {
      let onBill = amount;
      try {
        const res = (await call.get('frappe.client.get_value', {
          doctype: 'POS Invoice',
          filters: { name: invoice },
          fieldname: ['discount_amount'],
        })) as { message?: { discount_amount?: number } };
        if (res?.message) onBill = Number(res.message.discount_amount) || 0;
      } catch (err) {
        console.error('Reloading the invoice failed:', err);
      }
      handlePanelDiscount({ amount: onBill });
      setLoyaltyDiscount(amount > 0 && onBill > 0);
    } finally {
      setReloadingBill(false);
    }
  };

  const handlePanelPayload = (panel: string, payload: unknown) =>
    setPanelPayload((prev) => {
      const next = { ...prev };
      if (payload === undefined) delete next[panel];
      else next[panel] = payload;
      return next;
    });

  /** A payment that was sent and answered with an error, or not at all. */
  const unanswered = useRef<{ payments: PaymentRow[]; result: PaymentResult } | null>(null);
  /** False when the bill is closed: with the payment sent before, or by someone else. */
  const stillOpen = async () => {
    const fresh = await refreshBill();
    if (!fresh || fresh.docstatus === 0) return true;
    const sent = unanswered.current;
    if (sent && holdsPayment(fresh, sent.payments)) onPaid({ ...sent.result, unconfirmed: true });
    return false;
  };

  const print = () =>
    printOrder({
      orderId: invoice,
      posProfile: posProfile!,
      printFormat: resolvePrintFormat(
        { custom_merged_pos_invoice: bill.custom_merged_pos_invoice },
        posProfile!.print_format
      ),
    });
  const printReason = (err: unknown) =>
    t('errors.print_failed', { reason: (err as Error)?.message || parseFrappeError(err) || 'Unknown error' });

  useEffect(() => {
    setSlow(false);
    if (working === null) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [working]);

  /** Runs one action at a time: a second press does nothing. */
  const exclusive = async (kind: 'pay' | 'print', action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setWorking(kind);
    setError(null);
    setPrinted(false);
    setJustPaidOnline(false);
    try {
      await action();
    } finally {
      busy.current = false;
      setWorking(null);
    }
  };

  const ignoreTaps = useRef<'until ready' | number>(openedByTap ? 'until ready' : 0);
  useLayoutEffect(() => {
    if (canPay && ignoreTaps.current === 'until ready') ignoreTaps.current = performance.now() + DOUBLE_TAP_MS;
  }, [canPay]);

  /** Prints only. Used where a print comes first, and to try again after a failed print. */
  const printBill = () =>
    exclusive('print', async () => {
      try {
        await print();
      } catch (err) {
        setError(printReason(err));
        return;
      }
      setPrintFailed(false);
      setPrintWithPayment(false); // it is on paper now
      setPrinted(true);
      setPaperTotal(savedTotal.current);
      ignoreTaps.current = 'until ready';
      await stillOpen();
      reloadTotals();
    });

  const pay = async () => {
    if (ignoreTaps.current === 'until ready' || performance.now() < ignoreTaps.current) return;
    await exclusive('pay', async () => {
      if (!canPay || !totals) return;
      setPrintFailed(false);
      if (unanswered.current && !(await stillOpen())) return;

      // The customer may have paid online while this was open: never collect on an old total.
      let fresh: PaymentTotals;
      try {
        fresh = await readTotals(totalsParams);
      } catch (err) {
        if (!(await stillOpen())) return;
        // A payment sent before is still unanswered: keep saying so, with Pay there to look again.
        if (unanswered.current && isNoAnswer(err)) {
          setError(t('errors.payment_no_answer'));
          return;
        }
        setTotals(null);
        setError(totalsFailure(err));
        return;
      }
      if (fresh.paid_online !== totals.paid_online || fresh.payable !== totals.payable) {
        setTotals(null);
        // Good news is told with the new amounts, not as an error.
        if (fresh.paid_online > totals.paid_online) setJustPaidOnline(true);
        else setError(t('payment.total_changed'));
        ignoreTaps.current = 'until ready';
        reloadTotals();
        return;
      }

      const request = {
        ...(panelOwnsDiscount
          ? { additionalDiscount: null }
          : isPrepaid
            ? savedFields
            : { additionalDiscount: discount.value, discountType: discount.type }),
        cashier,
        customer,
        invoice,
        owner: cashier,
        payments: rows,
        pos_profile: profileName,
        table,
        submit_invoice: printWithPayment ? 0 : 1,
        // Sent only when a panel handed something over.
        ...(Object.keys(panelPayload).length > 0 ? { extension_payload: panelPayload } : {}),
      };

      const result = { paid: due, change, closedOnline: nothingToCollect };
      let onPaper = false;
      try {
        await call.post(`${ORDER_API}.make_invoice`, request);
        if (printWithPayment) {
          // The draft now has the payment and discount, so they are on the paper. Submit only once it printed.
          try {
            await print();
          } catch (err) {
            console.error('Print failed:', err);
            setPrintFailed(true);
            await stillOpen(); // the draft was saved with this discount
            setError(`${printReason(err)} ${t('payment.not_taken')}`);
            return;
          }
          onPaper = true;
          setPaperTotal(totals.payable);
          await call.post(`${ORDER_API}.submit_order_invoice`, { invoice });
        }
      } catch (err) {
        console.error('Payment failed:', err);
        if (onPaper) setPrintWithPayment(false); // the next try does not print it again
        // It may have gone through although the answer was lost.
        unanswered.current = { payments: rows, result };
        if (!(await stillOpen())) return;
        // Pay stays: the next tap reads the bill first. Reading the total now would only fail and hide this.
        if (isNoAnswer(err)) {
          setError(t('errors.payment_no_answer'));
          return;
        }
        setError(
          isServerBusy(err)
            ? `${t('errors.server_busy')} ${t('payment.not_taken')}`
            : parseFrappeError(err, t('errors.payment_failed'))
        );
        // The server may have refused because the bill changed: show what it asks for now.
        reloadTotals();
        return;
      }
      onPaid(result);
    });
  };

  return {
    currency,
    paymentModes,
    maxDiscountPercentage: Number(posProfile?.max_discount_percentage) || 0,
    totals,
    totalsFailed: totals === null && !loadingTotals,
    retryTotals: () => {
      setError(null);
      reloadTotals();
    },
    version,
    prepaid,
    isPrepaid,
    nothingToCollect,
    nothingDue,
    due,
    entered,
    remaining,
    overWithoutCash,
    change,
    // methods
    mode,
    isCash,
    chooseMode,
    cashReceived: cashReceived ?? amountText(due),
    cashIsExact: cashReceived === null,
    setCashReceived,
    split,
    setSplit: (on: boolean) => {
      setSplit(on);
      setSplitAmounts({});
      setCashReceived(null);
    },
    splitAmounts,
    setSplitAmount: (id: string, value: string) => setSplitAmounts((amounts) => ({ ...amounts, [id]: value })),
    restHere,
    // discount
    discount,
    discountAllowed: posProfile?.enable_discount === 1 && !isPrepaid,
    discountUnsaved,
    applyDiscount,
    panelOwnsDiscount,
    panelDiscount,
    loyaltyDiscount,
    // loyalty and panels
    panels: isPrepaid ? [] : panels,
    loyalty: isPrepaid ? null : loyalty,
    loyaltyLabel: loyalty?.capabilities.provider_label || t('payment.loyalty'),
    loyaltyOpen,
    customer,
    setCustomer,
    resetCustomer: () => setCustomer(bill.customer),
    setLoyaltyActive,
    handlePanelDiscount,
    handlePanelPayload,
    handleLoyaltyDiscount,
    handleLoyaltyTender: async () => reloadTotals(),
    // printing and paying
    printOptional,
    printWithPayment,
    setPrintWithPayment,
    mustPrintFirst,
    paperOutdated: totals !== null && paperTotal !== null && paperTotal !== totals.payable,
    printFailed,
    printed,
    slow,
    justPaidOnline,
    printBill,
    pay,
    canPay,
    mayBill,
    working,
    error,
  };
}

const discountKeyOf = (discount: Discount) => `${discount.type}:${discount.value}`;

export type Payment = ReturnType<typeof usePayment>;
