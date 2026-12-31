import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { call, formatCurrency, parseFrappeError, isServerAnswer } from '@ury/core';
import { type Customer, usePOSStore } from '../../store/pos-store';
import { useRootStore } from '../../store/root-store';
import { t } from '../../i18n';
import { resolvePrintFormat } from '../../lib/invoice-api';
import { checkBillBeforePayment, type PaymentTotals } from '../../lib/payment-api';
import { getRegisteredPaymentPanels } from '../../lib/payment-panels';
import { loyaltyConfig } from '../../lib/pos-loyalty-api';
import { mayTakePayment } from '../../lib/may-take-payment';
import { prepaidOf, readTotals, roundMoney } from '../../lib/prepaid';
import { printOrder } from '../../lib/print';
import { isUnnamedCustomer } from '../../lib/unnamed-customer';
import { amountText, savedDiscount, type Bill, type Discount } from './bill';

/** A second tap must not land on a button that has just changed: Save and pay or Print bill into Pay, or Pay into another amount. */
const DOUBLE_TAP_MS = 600;
/** After this the page says that it is still working: a busy server can take most of a minute to answer. */
const SLOW_MS = 8000;

const ORDER_API = 'ury.ury.doctype.ury_order.ury_order';

export interface PaymentResult {
  /** What was collected: what the bill asked for, or less when a part may stay open. */
  paid: number;
  change: number;
  /** What the guest still owes on the closed bill. */
  leftOpen: number;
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
  const { paymentModes, cashModes, fetchPaymentModes, posProfile, currency } = usePOSStore();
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
  /** The discount the cashier chose here; null: none was, so the bill keeps what it has. */
  const [chosenDiscount, setChosenDiscount] = useState<Discount | null>(null);
  const [totals, setTotals] = useState<PaymentTotals | null>(null);
  const [loadingTotals, setLoadingTotals] = useState(true);
  const [version, setVersion] = useState(0);
  const reloadTotals = () => {
    setLoadingTotals(true);
    setVersion((v) => v + 1);
  };
  /** The totals on the screen when Pay was pressed and did not go through: the next ones are compared with them. */
  const pressedOn = useRef<PaymentTotals | null>(null);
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
  // With the name, so that the page can say who owes a part left open.
  const [guest, setGuest] = useState({ id: bill.customer, name: bill.customer_name || bill.customer });
  const customer = guest.id;
  const billGuest = { id: bill.customer, name: bill.customer_name || bill.customer };
  const setCustomer = (id: string, name?: string | null) =>
    setGuest(id === bill.customer ? billGuest : { id, name: name || id });
  /** The customer the cashier chose on this page; loyalty goes back to them, not to the bill's. */
  const [picked, setPicked] = useState<Customer | null>(null);
  /** Counts the choices made: loyalty starts again after each, so that it holds nobody from before. */
  const [choice, setChoice] = useState(0);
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
  /** Adds a sentence to the message above Pay. */
  const say = (text: string) => setError((said) => (said ? `${said} ${text}` : text));
  /** Money arrived online between opening the bill and Pay. */
  const [justPaidOnline, setJustPaidOnline] = useState(false);

  useEffect(() => {
    fetchPaymentModes();
  }, [fetchPaymentModes]);

  // As the page opens: apps may correct the draft (an offer that ran out comes off now, not after Pay) and say why.
  // Pay waits for the answer.
  const [billChecked, setBillChecked] = useState(false);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    checkBillBeforePayment(invoice)
      .then(async (notices) => {
        if (!notices.length) return;
        notices.forEach(say);
        await refreshBill();
        reloadTotals();
      })
      .catch((err) => console.error('Bill check failed:', err)) // Pay still refuses what is wrong with the bill
      .finally(() => setBillChecked(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice]);

  const saved = savedDiscount(bill);
  const discount = chosenDiscount ?? saved;
  /** A discount entered here, as opposed to one taken off. */
  const typedDiscount = chosenDiscount !== null && chosenDiscount.value !== null ? chosenDiscount : null;
  const discountUnsaved =
    chosenDiscount !== null && !paidOnBill && !panelOwnsDiscount && discountKeyOf(chosenDiscount) !== discountKeyOf(saved);
  const changedDiscount = discountUnsaved ? chosenDiscount : null;
  /** A saved percentage goes back as it is: kept as an amount, a return of some of the dishes would refund too little. */
  const keptPercentage = ({ type, value }: Discount, merged: boolean) =>
    type === 'percentage' && value !== null && !merged && posProfile?.enable_discount === 1 && mayDiscount(user) && !panelOwnsDiscount
      ? value
      : null;
  const merged = Boolean(bill.custom_merged_pos_invoice);
  const kept = keptPercentage(saved, merged);
  const discountKey = changedDiscount ? discountKeyOf(changedDiscount) : kept === null ? null : `kept:${kept}`;
  const totalsParams = (changed: Discount | null, percentage = kept) => ({
    invoice,
    pos_profile: profileName,
    table,
    ...discountFields(changed ?? (percentage === null ? null : { type: 'percentage', value: percentage })),
  });

  useEffect(() => {
    let cancelled = false;
    setLoadingTotals(true);
    readTotals(totalsParams(changedDiscount))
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
        const before = pressedOn.current;
        pressedOn.current = null;
        if (before && result.paid_online > before.paid_online) {
          setJustPaidOnline(true); // good news, told with the new amounts and not as an error
        } else if (before && (result.payable !== before.payable || result.paid_online !== before.paid_online)) {
          setCashReceived(null);
          setSplitAmounts({});
          ignoreTaps.current = 'until ready';
          const now = t('payment.total_now', { amount: formatCurrency(prepaidOf(result).toCollect) });
          say(now);
        }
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
        if (changedDiscount && changedDiscount.value !== null && acceptedDiscount.current !== discountKey) {
          // The server refused the discount: go back to what the bill has.
          setError(message);
          setChosenDiscount(null);
          return;
        }
        // It may have been closed on another screen.
        const open = await stillOpen();
        if (cancelled || !open) return;
        if (unanswered.current && isNoAnswer(err)) {
          // Keep saying that the payment may have gone through. Pay looks at the bill first.
          setError(t('errors.payment_no_answer'));
          setLoadingTotals(false);
          return;
        }
        setError(message);
        setTotals(null);
        setLoadingTotals(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice, profileName, table, discountKey, panelOwnsDiscount, paidOnBill, version]);

  const prepaid = totals ? prepaidOf(totals) : null;
  const isPrepaid = paidOnBill || (prepaid !== null && prepaid.state !== 'none');
  const nothingToCollect = prepaid?.state === 'covered';
  const due = prepaid?.toCollect ?? 0;
  // Points or a discount cover all of it.
  const nothingDue = prepaid?.state === 'none' && due === 0;

  const mode =
    chosenMode && paymentModes.includes(chosenMode)
      ? chosenMode
      : (paymentModes.find((id) => cashModes.includes(id)) ?? paymentModes[0]);
  const isCash = cashModes.includes(mode);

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
  const notCash = rows.reduce((sum, row) => (cashModes.includes(row.mode_of_payment) ? sum : sum + row.amount), 0);
  const overWithoutCash = Math.max(0, roundMoney(notCash - due));
  const change = overWithoutCash > 0 ? 0 : Math.max(0, roundMoney(entered - due));

  /** The POS Profile lets a bill close with a part unpaid. Not with money received online: that must fit the total. */
  const partAllowed = remaining > 0 && entered > 0 && !isPrepaid && Number(posProfile?.allow_partial_payment) === 1;
  // Nobody can be asked for the rest of an unnamed bill.
  const partNeedsCustomer = partAllowed && isUnnamedCustomer(posProfile, customer);
  const partPayment = partAllowed && !partNeedsCustomer;

  const loyaltyOpen = loyaltyActive && !isPrepaid;
  const settled = totals !== null && !loadingTotals && !reloadingBill && working === null;
  const canPay =
    settled &&
    billChecked &&
    mayBill &&
    !mustPrintFirst &&
    prepaid?.state !== 'over' &&
    !loyaltyOpen &&
    (nothingToCollect || (rows.length > 0 && (remaining === 0 || partPayment) && overWithoutCash === 0));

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
    setChosenDiscount(next);
  };

  const handlePanelDiscount = ({ amount }: { amount: number }) => {
    setPanelDiscount(amount > 0 ? amount : 0);
    if (amount > 0) setChosenDiscount(null);
    reloadTotals(); // the panel changed the draft on the server
    void refreshBill();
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
  /**
   * Reads the bill again. `open` is false when it is closed: with the payment sent before, or by someone else.
   * `read` is false when there was no answer. `moved` means that its discount is not the one this page knew: what the
   * cashier chose was for another bill, so it is dropped; `dropped` when that was a discount the bill does not have.
   */
  const lookAtBill = async () => {
    const fresh = await refreshBill();
    if (!fresh) return { open: true, read: false, moved: false, dropped: false, percentage: kept };
    if (fresh.docstatus === 0) {
      const moved = discountKeyOf(savedDiscount(fresh)) !== discountKeyOf(saved);
      if (moved) setChosenDiscount(null);
      const dropped = moved && typedDiscount !== null && discountKeyOf(savedDiscount(fresh)) !== discountKeyOf(typedDiscount);
      return { open: true, read: true, moved, dropped, percentage: keptPercentage(savedDiscount(fresh), Boolean(fresh.custom_merged_pos_invoice)) };
    }
    const sent = unanswered.current;
    if (sent && holdsPayment(fresh, sent.payments)) onPaid({ ...sent.result, unconfirmed: true });
    return { open: false, read: true, moved: false, dropped: false, percentage: null };
  };
  const stillOpen = async () => (await lookAtBill()).open;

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
      if ((await lookAtBill()).dropped) say(t('payment.discount_removed'));
      reloadTotals();
    });

  const pay = async () => {
    if (ignoreTaps.current === 'until ready' || performance.now() < ignoreTaps.current) return;
    await exclusive('pay', async () => {
      if (!canPay || !totals) return;
      setPrintFailed(false);
      // Another till may have changed the bill, or the customer may have paid online, while this was open: never
      // collect on an old total.
      const now = await lookAtBill();
      if (!now.open) return;
      const params = totalsParams(now.moved ? null : changedDiscount, now.percentage);
      let fresh: PaymentTotals;
      try {
        fresh = await readTotals(params);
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
        pressedOn.current = totals;
        if (now.dropped) say(t('payment.discount_removed'));
        ignoreTaps.current = 'until ready';
        reloadTotals();
        return;
      }

      const request = {
        ...params, // the bill is saved with the discount its total was read with
        cashier,
        customer,
        owner: cashier,
        payments: rows,
        submit_invoice: printWithPayment ? 0 : 1,
        // Sent only when a panel handed something over.
        ...(Object.keys(panelPayload).length > 0 ? { extension_payload: panelPayload } : {}),
      };

      const result = { paid: partPayment ? entered : due, change, leftOpen: remaining, closedOnline: nothingToCollect };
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
        const now = await lookAtBill();
        if (!now.open) return;
        if (isNoAnswer(err)) {
          setError(t('errors.payment_no_answer'));
          // Without an answer now either, Pay stays: the next tap reads the bill first.
          if (!now.read) return;
        } else if (isServerBusy(err)) {
          setError(`${t('errors.server_busy')} ${t('payment.not_taken')}`);
        } else {
          setError(parseFrappeError(err, t('errors.payment_failed')));
          // An app may have changed the discount sent with the payment, and the bill now has the result.
          setChosenDiscount(null);
        }
        // Printed: the bill was saved with the discount before it was refused.
        const refused = !isNoAnswer(err) && !isServerBusy(err) && discountUnsaved && typedDiscount !== null;
        if (!onPaper && (now.dropped || refused)) say(t('payment.discount_removed'));
        // The server may have refused because the bill changed: show what it asks for now.
        pressedOn.current = totals;
        reloadTotals();
        return;
      }
      onPaid(result);
    });
  };

  return {
    currency,
    paymentModes,
    cashModes,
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
    partPayment,
    partNeedsCustomer,
    picked,
    choice,
    pickCustomer: (next: Customer | null) => {
      setPicked(next);
      setChoice((n) => n + 1);
      setGuest(next ?? billGuest);
    },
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
    resetCustomer: () => setGuest(picked ?? billGuest),
    customerName: guest.name,
    /** The customer the bill will go to, when the cashier has put another than the saved one on it. */
    owes: customer === bill.customer ? null : guest.name,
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

/** The roles from which the server takes a discount, also one that is already on the bill. */
const DISCOUNT_ROLES = ['URY Manager', 'URY Cashier', 'System Manager'];
const mayDiscount = (user: { name: string; roles?: string[] | null } | null) =>
  user?.name === 'Administrator' || Boolean(user?.roles?.some((role) => DISCOUNT_ROLES.includes(role)));

/** Without a discount the type says nothing. */
const discountKeyOf = ({ type, value }: Discount) => (value === null ? 'none' : `${type}:${value}`);

/**
 * Without a changed discount and without a saved percentage nothing is sent: a saved amount sent back counts as a new
 * one, which is refused where the profile allows none, and worked out again on the profile's base, so the total is not
 * the one on the bill. Without a type the server keeps the amount the bill has.
 */
const discountFields = (changed: Discount | null) =>
  changed
    ? { additionalDiscount: changed.value, discountType: changed.value === null ? ('percentage' as const) : changed.type }
    : { additionalDiscount: null };

export type Payment = ReturnType<typeof usePayment>;
