import React, { Suspense, useRef, useState, useEffect } from 'react';
import { X, Coins, Printer } from 'lucide-react';
import { usePOSStore } from '../store/pos-store';
import { formatCurrency, parseFrappeError } from '@ury/core';
import { Button, Input, Dialog, DialogContent, showToast } from '@ury/ui';
import { call } from '@ury/core';
import type { DiscountType, PaymentTotals } from '../lib/payment-api';
import { prepaidOf, readTotals, roundMoney, savedDiscountFields } from '../lib/prepaid';
import { DEFAULT_PAYMENT_MODE } from '../data/order-types';
import { t } from '../i18n';
import { printOrder } from '../lib/print';
import { resolvePrintFormat, type POSInvoice } from '../lib/invoice-api';
import { getRegisteredPaymentPanels } from '../lib/payment-panels';
import { loyaltyConfig } from '../lib/pos-loyalty-api';
import LoyaltyRedeemPanel from './LoyaltyRedeemPanel';
import PrepaidNotice from './payment/PrepaidNotice';

// Loaded only when an installed app has registered a payment panel, so other sites do not download it.
const PaymentPanelSlot = React.lazy(() => import('./PaymentPanelSlot'));

interface PaymentDialogProps {
  order?: (Pick<POSInvoice, 'custom_merged_pos_invoice'> & { invoice_printed?: string | number }) | null;
  onClose: () => void;
  invoice: string;
  customer: string;
  posProfile: string;
  table: string | null;
  tableLabel?: string | null;
  cashier: string;
  owner: string;
  fetchOrders: () => Promise<void>;
  clearSelectedOrder: () => void;
  discountPercentage?: number;
  discountAmount?: number;
}

const PaymentDialog: React.FC<PaymentDialogProps> = ({
  order,
  onClose,
  invoice,
  customer,
  posProfile,
  table,
  tableLabel,
  cashier,
  owner,
  fetchOrders,
  clearSelectedOrder,
  discountPercentage,
  discountAmount
}) => {
  const { paymentModes, fetchPaymentModes, posProfile: storePosProfile, currencySymbol, currency: posCurrency } = usePOSStore();
  const enablePaymentWithoutPrinting = Boolean(
    Number(storePosProfile?.enable_payment_without_printing) === 1 ||
    Number((storePosProfile as any)?.custom_enable_payment_without_printing) === 1
  );
  const [isProcessing, setIsProcessing] = useState(false);
  const [printInvoice, setPrintInvoice] = useState(enablePaymentWithoutPrinting);
  const [error, setError] = useState<string | null>(null);
  // Reopened orders keep their discount type: percentage wins, otherwise a fixed amount
  const initialDiscountType: DiscountType =
    !discountPercentage && discountAmount && discountAmount > 0 ? 'amount' : 'percentage';
  const initialDiscountValue = discountPercentage
    ? String(discountPercentage)
    : (discountAmount && discountAmount > 0 ? String(discountAmount) : '');
  const [discountType, setDiscountType] = useState<DiscountType>(initialDiscountType);
  const [discountValue, setDiscountValue] = useState<string>(initialDiscountValue);
  // The discount sent to the server: only what was applied, so the payment matches the total shown
  const [appliedDiscountValue, setAppliedDiscountValue] = useState<number | null>(
    initialDiscountValue ? parseFloat(initialDiscountValue) : null
  );
  // Always the server's figures, so the amount collected is the amount on the saved bill
  const [totals, setTotals] = useState<PaymentTotals | null>(null);
  const [isLoadingTotals, setIsLoadingTotals] = useState(true);
  const [paymentInputs, setPaymentInputs] = useState<{ [mode: string]: string }>({});
  // Payment panels registered by other apps (none by default). A panel that has put a discount on the draft invoice owns the
  // bill's discount: the cashier's own discount is off and neither get_payment_totals nor make_invoice is asked to change it.
  const [panels] = useState(getRegisteredPaymentPanels);
  const [panelDiscount, setPanelDiscount] = useState(0);
  const [billCustomer, setBillCustomer] = useState(customer);
  const [panelPayload, setPanelPayload] = useState<Record<string, unknown>>({});
  const panelOwnsDiscount = panelDiscount > 0;
  // Bumped after a panel changed the draft on the server, so the totals are read again.
  const [draftVersion, setDraftVersion] = useState(0);
  // Cashier loyalty, shown only when URY Loyalty Settings enables it (see lib/pos-loyalty-api.ts).
  const [loyaltyCfg] = useState(() => loyaltyConfig());
  const loyaltyEnabled = loyaltyCfg !== null;
  // The bill discount currently comes from loyalty points (summary label), and the draft is being re-read after a change.
  const [loyaltyDiscount, setLoyaltyDiscount] = useState(false);
  const [reloadingInvoice, setReloadingInvoice] = useState(false);
  const [loyaltyTouched, setLoyaltyTouched] = useState(false);
  // Loyalty is part-way (member found, code or points step not applied): Pay waits until the cashier finishes or cancels.
  const [loyaltyActive, setLoyaltyActive] = useState(false);
  // The discount on the saved bill. Printing saves the draft, and with it the discount applied here.
  const savedDiscount = useRef<{ type: DiscountType; value: number | null }>({
    type: initialDiscountType,
    value: parseFloat(initialDiscountValue) || null,
  });
  // Money was already received online. The bill then keeps the discount it has: no discount, loyalty or panel is offered,
  // because they would change a total that is already paid.
  const [paidOnBill, setPaidOnBill] = useState(false);
  const lastPaidOnline = useRef<number | null>(null);
  const paying = useRef(false);
  // The discount the server last accepted: a later failure to read the totals is then not about the discount.
  const acceptedDiscount = useRef<string | null>(null);
  const maxDiscountPercentage = Number(storePosProfile?.max_discount_percentage) || 0;

  useEffect(() => {
    fetchPaymentModes();
  }, [fetchPaymentModes]);

  // Without an applied discount the type does not change the total
  const appliedDiscountType = appliedDiscountValue === null ? 'percentage' : discountType;

  const discountKey = `${appliedDiscountType}:${appliedDiscountValue}`;
  const totalsParams = {
    invoice,
    pos_profile: posProfile,
    table,
    // A panel's discount is already on the draft: leave it as it is.
    ...(panelOwnsDiscount
      ? { additionalDiscount: null }
      : paidOnBill
      ? savedDiscountFields(savedDiscount.current, storePosProfile?.enable_discount === 1)
      : { additionalDiscount: appliedDiscountValue, discountType: appliedDiscountType }),
  };

  useEffect(() => {
    let cancelled = false;
    setIsLoadingTotals(true);
    readTotals(totalsParams)
      .then((result) => {
        if (cancelled) return;
        if (result.paid_online > 0 !== paidOnBill) {
          // Read again with the discount the bill will be closed with.
          setPaidOnBill(result.paid_online > 0);
          return;
        }
        if (lastPaidOnline.current !== null && lastPaidOnline.current !== result.paid_online) {
          setPaymentInputs({}); // typed for another amount
        }
        lastPaidOnline.current = result.paid_online;
        acceptedDiscount.current = discountKey;
        setTotals(result);
        setIsLoadingTotals(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(parseFrappeError(err, t('payment.total_load_failed')));
        if (appliedDiscountValue !== null && !paidOnBill && acceptedDiscount.current !== discountKey) {
          // The server refused the discount: go back to the full bill
          setAppliedDiscountValue(null);
        } else {
          setTotals(null);
          setIsLoadingTotals(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [invoice, posProfile, table, appliedDiscountValue, appliedDiscountType, panelOwnsDiscount, paidOnBill, draftVersion]);

  const handleApplyDiscount = () => {
    const value = parseFloat(discountValue);
    if (isNaN(value) || value <= 0) {
      setError(t('errors.invalid_discount'));
      return;
    }
    if (discountType === 'percentage' && value > 100) {
      setError(t('errors.discount_exceeds_max'));
      return;
    }
    if (discountType === 'amount' && totals && value > totals.subtotal) {
      setError(t('errors.discount_amount_exceeds_total'));
      return;
    }
    // Before the totals load an amount cannot be compared; the server checks the limit as well
    const percentage = discountType === 'percentage' ? value : (value * 100) / (totals?.subtotal || Infinity);
    if (maxDiscountPercentage && percentage > maxDiscountPercentage + 0.005) {
      setError(t('errors.discount_above_limit', { limit: `${maxDiscountPercentage}%` }));
      return;
    }
    setAppliedDiscountValue(value);
    setError(null);
  };

  const handlePanelDiscount = ({ amount }: { amount: number; roundedTotal?: number | null }) => {
    setPanelDiscount(amount > 0 ? amount : 0);
    if (amount > 0) {
      setAppliedDiscountValue(null);
      setDiscountValue('');
    }
    // The panel changed the draft on the server: read the totals again.
    setDraftVersion((version) => version + 1);
  };

  // Points were applied or removed on the server: re-read the draft's discount before payment can go ahead,
  // so make_invoice never resends a discount the bill no longer has.
  const handleLoyaltyDiscount = async (amount: number) => {
    setLoyaltyTouched(true);
    setReloadingInvoice(true);
    try {
      let discount = amount;
      try {
        const res = (await call.get('frappe.client.get_value', {
          doctype: 'POS Invoice',
          filters: { name: invoice },
          fieldname: ['discount_amount'],
        })) as { message?: { discount_amount?: number } };
        const doc = res?.message;
        if (doc) discount = Number(doc.discount_amount) || 0;
      } catch (err) {
        console.error('Reloading the invoice failed:', err);
      }
      handlePanelDiscount({ amount: discount });
      setLoyaltyDiscount(amount > 0 && discount > 0);
    } finally {
      setReloadingInvoice(false);
    }
  };

  // Points paid as a payment line (tender): the bill and its customer changed on the server; read the totals again.
  const handleLoyaltyTender = async (_amount: number) => {
    setLoyaltyTouched(true);
    setDraftVersion((version) => version + 1);
  };

  // The list behind the dialog still shows the old totals after a points change; refresh it when closing without paying.
  const handleClose = () => {
    onClose();
    if (loyaltyTouched) void fetchOrders();
  };

  const handlePanelPayload = (panel: string, payload: unknown) =>
    setPanelPayload((prev) => {
      const next = { ...prev };
      if (payload === undefined) delete next[panel];
      else next[panel] = payload;
      return next;
    });

  // Sent only when a panel handed something over; the request is otherwise exactly as before.
  const extensionFields = Object.keys(panelPayload).length > 0 ? { extension_payload: panelPayload } : {};

  // Editing the value after Apply drops the applied discount until Apply is clicked again
  const handleDiscountValueChange = (value: string) => {
    setDiscountValue(value);
    if (appliedDiscountValue !== null && parseFloat(value) !== appliedDiscountValue) {
      setAppliedDiscountValue(null);
    }
  };

  const handleDiscountTypeChange = (type: DiscountType) => {
    if (type === discountType) return;
    setDiscountType(type);
    setDiscountValue('');
    setAppliedDiscountValue(null);
    setError(null);
  };

  // Order summary logic
  const subtotal = totals?.subtotal ?? 0;
  const appliedDiscount = totals?.discount ?? 0;
  const prepaid = totals ? prepaidOf(totals) : null;
  const isPrepaid = paidOnBill || (prepaid !== null && prepaid.state !== 'none');
  // What the payment rows must reach: the bill less any points paid (a payment line, shown as its own row) and less
  // what was paid online.
  const finalTotal = prepaid?.toCollect ?? 0;
  const pointsPaid = totals?.loyalty ?? 0;
  const billTotal = totals?.bill_total ?? (totals?.payable ?? 0) + pointsPaid;
  const discountFields = panelOwnsDiscount
    ? { additionalDiscount: null }
    : isPrepaid
    ? savedDiscountFields(savedDiscount.current, storePosProfile?.enable_discount === 1)
    : { additionalDiscount: appliedDiscountValue, discountType };
  const finalAdjustment = roundMoney(billTotal - (subtotal - appliedDiscount));
  const loyaltyLabel = loyaltyCfg?.capabilities.provider_label || t('payment.loyalty');
  const canPay = !isProcessing && !isLoadingTotals && prepaid !== null && prepaid.state !== 'over';
  const nothingToCollect = prepaid?.state === 'covered';
  const loyaltyOpen = loyaltyActive && !isPrepaid;

  // Calculate split payment total
  const payments = (nothingToCollect ? [] : paymentModes)
    .map((mode: any) => {
      const id = typeof mode === 'string' ? mode : mode.id;
      const amount = parseFloat(paymentInputs[id] || '');
      return amount > 0 ? { mode_of_payment: id, amount } : null;
    })
    .filter(Boolean);
  const paymentsTotal = roundMoney(payments.reduce((sum, p: any) => sum + p.amount, 0));
  const shortfall = roundMoney(finalTotal - paymentsTotal);
  const isShort = shortfall > 0;

  useEffect(()=>{
    const defaultPaymentModePresent=paymentModes.find((mode)=>mode===DEFAULT_PAYMENT_MODE)
    //only one payment mode should be present, then autofill the final amount, if not do not fill
    const otherPaymentModesNotEntered=Object.keys(paymentInputs).length<=1;
    if(finalTotal && paymentModes && DEFAULT_PAYMENT_MODE && defaultPaymentModePresent && otherPaymentModesNotEntered){
      //check if default payment mode is present in paymentModes
      setPaymentInputs((prev)=>({ 
        ...prev,
        [DEFAULT_PAYMENT_MODE]:String(finalTotal) 
      }))
    }
  },[finalTotal,paymentModes,prepaid?.paidOnline])

  // Helper to calculate remaining balance
  const getRemainingBalance = (currentId: string) => {
    const totalEntered = Object.entries(paymentInputs)
      .filter(([id]) => id !== currentId)
      .reduce((sum, [_, val]) => sum + (parseFloat(val) || 0), 0);
    return Math.max(0, roundMoney(finalTotal - totalEntered));
  };

  // Handler for input focus to auto-fill remaining balance
  const handlePaymentInputFocus = (id: string) => {
    setPaymentInputs(inputs => {
      // Only auto-fill if the field is empty or zero
      if (!inputs[id] || parseFloat(inputs[id]) === 0) {
        const remaining = getRemainingBalance(id);
        return { ...inputs, [id]: remaining > 0 ? String(remaining) : '' };
      }
      return inputs;
    });
  };

  const handlePayment = async () => {
    if (paying.current) return; // a second press before the button is disabled
    paying.current = true;
    setIsProcessing(true);
    setError(null);
    try {
      const wasAlreadyPrinted = order ? String(order.invoice_printed) !== '0' : false;
      if (!enablePaymentWithoutPrinting && !wasAlreadyPrinted) {
        setError(t('errors.please_print_first'));
        showToast.error(t('errors.please_print_first'));
        setIsProcessing(false);
        return;
      }

      // The customer may have paid online while this was open: never collect on an old total.
      let fresh: PaymentTotals;
      try {
        fresh = await readTotals(totalsParams);
      } catch (err) {
        setTotals(null);
        setError(parseFrappeError(err, t('payment.total_load_failed')));
        return;
      }
      if (fresh.paid_online !== totals?.paid_online || fresh.payable !== totals?.payable) {
        setTotals(null);
        setError(t(fresh.paid_online > (totals?.paid_online ?? 0) ? 'paid_online.just_paid' : 'payment.total_changed'));
        setDraftVersion((version) => version + 1);
        return;
      }

      if (printInvoice) {
        // Step 1: Save draft invoice with discount and payment modes without submitting
        await call.post('ury.ury.doctype.ury_order.ury_order.make_invoice', {
          ...discountFields,
          cashier,
          customer: billCustomer,
          invoice,
          owner,
          payments,
          pos_profile: posProfile,
          table,
          submit_invoice: 0,
          ...extensionFields,
        });

        if (!isPrepaid) savedDiscount.current = { type: discountType, value: panelOwnsDiscount ? null : appliedDiscountValue };

        // Step 2: Print invoice with discount and payment modes included
        if (storePosProfile) {
          try {
            await printOrder({
              orderId: invoice,
              posProfile: storePosProfile,
              printFormat: resolvePrintFormat(order || {}, storePosProfile.print_format),
            });
          } catch (printErr: any) {
            console.error('Print failed:', printErr);
            const reason = printErr?.message || parseFrappeError(printErr) || 'Unknown error';
            setError(`${t('errors.print_failed', { reason })} ${t('payment.payment_not_processed')}`);
            showToast.error(`${t('errors.print_failed', { reason })} ${t('payment.payment_not_processed')}`);
            setIsProcessing(false);
            return;
          }
        }

        // Step 3: Print succeeded! Submit the invoice to finalize payment
        await call.post('ury.ury.doctype.ury_order.ury_order.submit_order_invoice', {
          invoice,
        });
      } else {
        await call.post('ury.ury.doctype.ury_order.ury_order.make_invoice', {
          ...discountFields,
          cashier,
          customer: billCustomer,
          invoice,
          owner,
          payments,
          pos_profile: posProfile,
          table,
          submit_invoice: 1,
          ...extensionFields,
        });
      }
      showToast.success(
        nothingToCollect ? t('paid_online.closed') : t('payment.success', { amount: formatCurrency(paymentsTotal) })
      );
      onClose();
      clearSelectedOrder();
      await fetchOrders();
    } catch (err) {
      console.error('Payment failed:', err);
      setError(parseFrappeError(err, t('errors.payment_failed')));
      // The server may have refused because the bill changed: show what it asks for now.
      setDraftVersion((version) => version + 1);
    } finally {
      paying.current = false;
      setIsProcessing(false);
    }
  };

  return (
    <Dialog open={true} onOpenChange={handleClose}>
      <DialogContent variant="xlarge" className="bg-white w-full max-w-4xl max-h-dialog-max-h flex flex-col md:flex-row p-0" showCloseButton={false}>
        {/* Left Column - Discount and Payment Mode */}
        <div className="md:w-1/2 p-6 border-b md:border-b-0 md:border-e border-border overflow-y-auto">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-2xl font-bold text-gray-900">{t('payment.title')}</h2>
            <Button
              onClick={handleClose}
              variant="ghost"
              size="icon"
              className="p-2"
            >
              <X className="w-5 h-5" />
            </Button>
          </div>

          {!isPrepaid && panels.length > 0 && (
            <Suspense fallback={null}>
              <PaymentPanelSlot
                panels={panels}
                invoice={invoice}
                customer={billCustomer}
                disabled={isProcessing}
                onDiscount={handlePanelDiscount}
                onCustomer={setBillCustomer}
                onPayload={handlePanelPayload}
              />
            </Suspense>
          )}

          {!isPrepaid && loyaltyEnabled && (
            <LoyaltyRedeemPanel
              invoice={invoice}
              currency={posCurrency}
              billTotal={loyaltyCfg?.capabilities.redeem_mode === 'tender' ? billTotal : subtotal}
              disabled={isProcessing}
              capabilities={loyaltyCfg?.capabilities}
              onCustomer={setBillCustomer}
              onDiscount={handleLoyaltyDiscount}
              onTender={handleLoyaltyTender}
              onPayload={(payload) => handlePanelPayload('pos_loyalty', payload)}
              onActiveChange={setLoyaltyActive}
              onCancel={() => setBillCustomer(customer)}
            />
          )}

          {/* Discount Section (conditional) */}
          {!isPrepaid && storePosProfile?.enable_discount === 1 && (
            <div className="space-y-4 mb-6">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-semibold">
                  {t('payment.apply_discount')}
                </h3>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    onClick={() => handleDiscountTypeChange('percentage')}
                    variant={discountType === 'percentage' ? 'default' : 'outline'}
                    size="sm"
                    aria-pressed={discountType === 'percentage'}
                    disabled={panelOwnsDiscount}
                  >
                    {t('payment.discount_type_percentage')}
                  </Button>
                  <Button
                    type="button"
                    onClick={() => handleDiscountTypeChange('amount')}
                    variant={discountType === 'amount' ? 'default' : 'outline'}
                    size="sm"
                    aria-pressed={discountType === 'amount'}
                    disabled={panelOwnsDiscount}
                    aria-label={t('payment.discount_type_amount')}
                    title={t('payment.discount_type_amount')}
                  >
                    {currencySymbol || t('payment.discount_type_amount')}
                  </Button>
                </div>
              </div>
              <div className="flex gap-2">
                <Input
                  type="number"
                  value={discountValue}
                  onChange={(e) => handleDiscountValueChange(e.target.value)}
                  placeholder={discountType === 'amount' ? t('payment.discount_amount_placeholder') : t('payment.discount_placeholder')}
                  size="sm"
                  className="flex-1"
                  disabled={panelOwnsDiscount}
                />
                <Button
                  onClick={handleApplyDiscount}
                  variant="default"
                  size="sm"
                  disabled={panelOwnsDiscount}
                >
                  {t('common.apply')}
                </Button>
              </div>
              {maxDiscountPercentage > 0 && (
                <p className="text-sm text-muted-foreground">
                  {t('payment.discount_limit_hint', { limit: `${maxDiscountPercentage}%` })}
                </p>
              )}
            </div>
          )}

          {isPrepaid && prepaid && <PrepaidNotice prepaid={prepaid} />}

          {/* Payment Methods Section - Split Payment */}
          {!nothingToCollect && prepaid?.state !== 'over' && (
          <div className="space-y-4 mb-6">
            <h3 className="text-lg font-semibold">{t('payment.payment_methods')}</h3>
            <div className="grid grid-cols-1 gap-3">
              {pointsPaid > 0 && (
                <div className="flex items-center gap-3" data-testid="payment-loyalty-row">
                  <span className="w-24 font-medium">{loyaltyLabel}</span>
                  <div className="flex flex-1 items-center justify-between rounded-md border border-border bg-gray-50 px-3 py-1.5 text-sm">
                    <span className="text-gray-600">{t('loyalty.points', { n: totals?.loyalty_points ?? 0 })}</span>
                    <span className="font-semibold tabular-nums" dir="ltr">{formatCurrency(pointsPaid)}</span>
                  </div>
                </div>
              )}
              {paymentModes.map((mode: any) => {
                const id = typeof mode === 'string' ? mode : mode.id;
                return (
                  <div key={id} className="flex items-center gap-3">
                    <span className="w-24 font-medium">{typeof mode === 'string' ? mode : mode.name}</span>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={paymentInputs[id] || ''}
                      onChange={e => setPaymentInputs(inputs => ({ ...inputs, [id]: e.target.value }))}
                      onFocus={() => handlePaymentInputFocus(id)}
                      placeholder={t('payment.amount_placeholder')}
                      className="flex-1"
                      size="sm"
                      disabled={!canPay}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between mt-2 text-sm">
              <span className="font-medium">{t('payment.total_entered')}</span>
              <span className={`${isShort ? 'text-amber-700' : 'text-green-600'} font-semibold flex items-center gap-1`}>
                {formatCurrency(paymentsTotal)} / {formatCurrency(finalTotal)}
                {paymentsTotal > finalTotal && (
                  <span className="text-yellow-700 font-semibold">
                    <Coins className="inline w-4 h-4 ms-1 text-yellow-500" />
                    <span className="text-yellow-500 font-bold ms-1">{formatCurrency(paymentsTotal - finalTotal)}</span>
                  </span>
                )}
              </span>
            </div>
            {isShort && (
              <p role="status" className="text-amber-700 text-sm font-medium">
                {t('payment.short_by', { amount: formatCurrency(shortfall) })}
              </p>
            )}
            {paymentsTotal > finalTotal && (
              <p className="text-yellow-700 text-sm font-medium">
                {t('payment.change_due', { amount: formatCurrency(paymentsTotal - finalTotal) })}
              </p>
            )}
          </div>
          )}
        </div>

        {/* Right Column - Order Summary and Pay Button */}
        <div className="md:w-1/2 p-6 overflow-y-auto">
          {/* Error Message */}
          {error && (
            <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
              <p className="text-red-700 text-sm">{error}</p>
              {!totals && !isLoadingTotals && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    setError(null);
                    setDraftVersion((version) => version + 1);
                  }}
                >
                  {t('common.try_again')}
                </Button>
              )}
            </div>
          )}

          {/* Order Summary */}
          <div className="space-y-3 mb-6">
            <h3 className="text-lg font-semibold">{t('payment.order_summary')}</h3>
            {tableLabel && (
              <div className="flex justify-between text-sm">
                <span className="text-gray-600">{t('tables.table_name')}</span>
                <span className="font-medium">{tableLabel}</span>
              </div>
            )}
            <div className="space-y-2 text-sm">
              {/* Subtotal (Grand Total) */}
              <div className="flex justify-between">
                <span className="text-gray-600">{t('payment.subtotal')}</span>
                <span>{formatCurrency(subtotal)}</span>
              </div>
              {/* Discount */}
              {appliedDiscount > 0 && !panelOwnsDiscount && (
                <div className="flex justify-between text-green-600">
                  <span>{t('payment.discount')}</span>
                  <span>-{formatCurrency(appliedDiscount)}</span>
                </div>
              )}
              {/* Discount put on the bill by a registered payment panel */}
              {panelOwnsDiscount && (
                <div className="flex justify-between text-green-600" data-testid="payment-panel-discount">
                  <span>{loyaltyDiscount ? t('payment.loyalty_points') : t('payment.discount')}</span>
                  <span dir="ltr">-{formatCurrency(appliedDiscount || panelDiscount)}</span>
                </div>
              )}
              {/* Adjustment (if any) */}
              {finalAdjustment !== 0 && (
                <div className="flex justify-between text-blue-600">
                  <span>{t('payment.adjustment')}</span>
                  <span>{finalAdjustment > 0 ? '+' : ''}{formatCurrency(finalAdjustment)}</span>
                </div>
              )}
              {/* Final Total (Rounded) */}
              <div className="border-t pt-2">
                <div className="flex justify-between font-semibold text-lg">
                  <span>{t('payment.total')}</span>
                  <span>{formatCurrency(billTotal)}</span>
                </div>
              </div>
              {/* Points paid: a payment line, then what is left to pay by cash or card */}
              {(pointsPaid > 0 || (prepaid !== null && isPrepaid)) && (
                <>
                  {pointsPaid > 0 && (
                    <div className="flex justify-between text-green-600" data-testid="payment-loyalty-paid">
                      <span>{t('payment.paid_with_points', { label: loyaltyLabel })}</span>
                      <span dir="ltr">-{formatCurrency(pointsPaid)}</span>
                    </div>
                  )}
                  {prepaid !== null && isPrepaid && (
                    <div className="flex justify-between text-success-700" data-testid="payment-paid-online">
                      <span>{t('paid_online.badge')}</span>
                      <span dir="ltr">-{formatCurrency(prepaid.paidOnline)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-semibold" data-testid="payment-to-pay">
                    <span>{t('payment.to_pay')}</span>
                    <span>{formatCurrency(finalTotal)}</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Print Invoice Checkbox */}
          {enablePaymentWithoutPrinting && (
            <div className="mb-4 flex items-center gap-2">
              <input
                id="print-invoice-checkbox"
                type="checkbox"
                checked={printInvoice}
                onChange={(e) => setPrintInvoice(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <label
                htmlFor="print-invoice-checkbox"
                className="text-sm font-medium text-gray-700 cursor-pointer select-none flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4 text-gray-500" />
                {t('payment.print_invoice')}
              </label>
            </div>
          )}

          {/* Payment Button */}
          {loyaltyOpen && (
            <p className="mb-2 text-center text-sm font-medium text-amber-700" role="status" data-testid="pay-loyalty-hint">
              {t('payment.finish_loyalty')}
            </p>
          )}
          <Button
            onClick={handlePayment}
            disabled={!canPay || reloadingInvoice || loyaltyOpen || (payments.length === 0 && !nothingToCollect)}
            variant={!canPay || loyaltyOpen || (payments.length === 0 && !nothingToCollect) ? "secondary" : "default"}
            className="w-full"
          >
            {isProcessing ? t('payment.processing') : nothingToCollect ? t('paid_online.close_bill') : t('payment.pay_button', { amount: formatCurrency(paymentsTotal > 0 ? paymentsTotal : finalTotal) })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default PaymentDialog;
