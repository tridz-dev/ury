import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, X } from 'lucide-react';
import { formatCurrency, parseFrappeError } from '@ury/core';
import { Button, cn, Spinner } from '@ury/ui';
import { getActiveDirection, t } from '../i18n';
import { orderTypeLabel } from '../data/order-types';
import { useRootStore } from '../store/root-store';
import { usePOSStore } from '../store/pos-store';
import ErrorState from '../components/common/ErrorState';
import BillPane from '../components/payment/BillPane';
import DiscountRow from '../components/payment/DiscountRow';
import LoyaltySection from '../components/payment/LoyaltySection';
import MethodPicker, { SplitRow } from '../components/payment/MethodPicker';
import OtherPanels from '../components/payment/OtherPanels';
import PaymentBar from '../components/payment/PaymentBar';
import PrintNotice from '../components/payment/PrintNotice';
import DrawerNotice from '../components/payment/DrawerNotice';
import PrepaidNotice from '../components/payment/PrepaidNotice';
import { billTableLabel, fetchBill, fetchBillLines, type Bill, type BillLines } from '../components/payment/bill';
import { usePayment, type PaymentResult } from '../components/payment/usePayment';
import { ordersPath, type PaymentRouteState } from '../lib/payment-route';

const Shell = ({ title, invoice, onBack, backDisabled, narrow = false, children }: {
  title?: string;
  invoice: string;
  onBack: () => void;
  backDisabled?: boolean;
  /** One column: there is little to do. */
  narrow?: boolean;
  children: ReactNode;
}) => (
  <div className="flex min-h-0 flex-1 flex-col bg-background text-foreground">
    <header className="shrink-0 border-b border-border bg-card">
      <div className={cn('mx-auto flex h-14 w-full items-center gap-grid-gap px-page-x', narrow ? 'max-w-screen-sm' : 'max-w-screen-xl')}>
        <Button variant="ghost" size="touch" className="-ms-3" onClick={onBack} disabled={backDisabled}>
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden="true" />
          {t('common.back')}
        </Button>
        <div className="flex min-w-0 items-baseline gap-3">
          <h1 className="min-w-0 truncate text-lg font-semibold">{title}</h1>
          <span className="shrink-0 text-sm text-muted-foreground" dir="ltr">{invoice}</span>
        </div>
      </div>
    </header>
    {children}
  </div>
);

const Outcome = ({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) => (
  <div className="flex flex-1 flex-col items-center justify-center gap-grid-gap overflow-y-auto bg-background p-page-x text-center text-foreground">
    {icon}
    <h1 className="text-2xl font-semibold">{title}</h1>
    {children}
  </div>
);

interface OpenBillProps {
  bill: Bill;
  openedByTap: boolean;
  notSent: string[];
  onDismissNotSent: () => void;
  refreshBill: () => Promise<Bill | null>;
  onPaid: (result: PaymentResult) => void;
  onBack: () => void;
}

const OpenBill = ({ bill, openedByTap, notSent, onDismissNotSent, refreshBill, onPaid, onBack }: OpenBillProps) => {
  const payment = usePayment({ bill, openedByTap, refreshBill, onPaid });
  const [lines, setLines] = useState<BillLines | null>(null);
  const [linesFailed, setLinesFailed] = useState(false);
  const { version } = payment;

  const loadLines = useCallback(() => {
    let live = true;
    setLinesFailed(false);
    fetchBillLines(bill).then(
      (result) => live && setLines(result),
      () => live && setLinesFailed(true)
    );
    return () => {
      live = false;
    };
    // `version`: the tax on the bill changes when the totals do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill, version]);
  useEffect(() => loadLines(), [loadLines]);

  // Nothing to collect here: only the message and the bill.
  const narrow = payment.nothingToCollect || payment.prepaid?.state === 'over';
  const where = billTableLabel(bill) ?? (bill.order_type ? orderTypeLabel(bill.order_type) : null);

  const notice = (
    <>
      {payment.prepaid && <PrepaidNotice prepaid={payment.prepaid} justPaid={payment.justPaidOnline} className="mb-3" />}
      {payment.mayBill && !payment.nothingDue && !narrow && <DrawerNotice bill={bill} />}
    </>
  );
  const billPane = linesFailed ? <ErrorState onRetry={loadLines} /> : <BillPane lines={lines} payment={payment} full={narrow} />;

  const guest =
    payment.picked && payment.picked.id === payment.customer ? payment.picked.name : bill.customer_name || bill.customer;

  return (
    <Shell
      title={[where, guest].filter(Boolean).join(getActiveDirection() === 'rtl' ? '، ' : ', ')}
      invoice={bill.name}
      onBack={onBack}
      backDisabled={payment.working !== null}
      narrow={narrow}
    >
      {notSent.length > 0 && (
        <div role="alert" className="shrink-0 border-b border-warning-tint-border bg-warning-tint text-warning-700">
          <div className="mx-auto flex w-full max-w-screen-xl items-center gap-3 px-page-x py-1">
            <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
            <p className="flex-1 text-sm font-medium">{t('success.not_sent_to_kitchen', { items: notSent.join(', ') })}</p>
            <Button variant="ghost" size="icon" onClick={onDismissNotSent} aria-label={t('common.dismiss')}>
              <X className="h-5 w-5" />
            </Button>
          </div>
        </div>
      )}
      {narrow ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-screen-sm space-y-3 px-page-x py-3">
            {notice}
            {billPane}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto lg:overflow-hidden">
          <div className="mx-auto grid w-full max-w-screen-xl gap-grid-gap px-page-x py-3 lg:h-full lg:grid-cols-12 lg:grid-rows-1">
            <div className="min-h-0 lg:col-span-5">{billPane}</div>
            <section
              aria-label={t('payment.pay_heading')}
              className="min-h-0 rounded-lg border border-border bg-card px-panelX py-panelY shadow lg:col-span-7 lg:h-full lg:overflow-y-auto"
            >
              {notice}
              <p className="text-sm font-medium text-muted-foreground">{t('payment.amount_due')}</p>
              {payment.nothingDue ? (
                <p className="mb-4 mt-1 text-2xl font-semibold" data-testid="payment-due">{t('payment.nothing_to_collect')}</p>
              ) : (
                <p className="mb-4 mt-1 text-5xl font-bold leading-none tabular-nums" data-testid="payment-due">
                  <span dir="ltr">{payment.totals ? formatCurrency(payment.due) : '...'}</span>
                </p>
              )}
              {payment.mayBill && (
                <div className="space-y-3">
                  <LoyaltySection payment={payment} bill={bill} />
                  <PrintNotice payment={payment} />
                  {!payment.nothingDue && <MethodPicker payment={payment} />}
                  <div className="grid gap-x-8 border-t border-border sm:auto-cols-fr sm:grid-flow-col">
                    {!payment.nothingDue && <SplitRow payment={payment} />}
                    {payment.discountAllowed && <DiscountRow payment={payment} />}
                  </div>
                  <OtherPanels payment={payment} invoice={bill.name} />
                </div>
              )}
            </section>
          </div>
        </div>
      )}
      <PaymentBar payment={payment} narrow={narrow} />
    </Shell>
  );
};

/** `/orders/:invoice/pay`: take the payment for one bill, or close a bill already paid online. */
const Payment = () => {
  const { invoice = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state ?? {}) as PaymentRouteState;
  const { posProfile } = usePOSStore();
  const [bill, setBill] = useState<Bill | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [result, setResult] = useState<PaymentResult | null>(null);
  const [notSent, setNotSent] = useState(state.notSentToKitchen ?? []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setBill(await fetchBill(invoice));
    } catch (err) {
      setLoadError(parseFrappeError(err, t('errors.failed_fetch_order')));
    }
  }, [invoice]);

  useEffect(() => {
    setBill(null);
    setResult(null);
    void load();
  }, [load]);

  /** Keeps what is shown when the read fails: only a clear answer closes the page. */
  const refreshBill = useCallback(async () => {
    try {
      const fresh = await fetchBill(invoice);
      // Read before every payment: an unchanged bill does not load its dishes again.
      setBill((shown) => (JSON.stringify(shown) === JSON.stringify(fresh) ? shown : fresh));
      // The order list keeps its own copy of the open bill.
      const { selectedOrder } = useRootStore.getState();
      if (selectedOrder?.name === invoice) {
        useRootStore.setState({ selectedOrder: { ...selectedOrder, invoice_printed: Number(fresh.invoice_printed) } });
      }
      return fresh;
    } catch {
      return null;
    }
  }, [invoice]);

  const onPaid = (paid: PaymentResult) => {
    setResult(paid);
    useRootStore.getState().clearSelectedOrder();
  };

  const goBack = () => {
    // To the orders by address, not by history: printing here moves the bill to another tab, and the first page of a
    // visit has no history.
    if (state.from && state.from !== '/orders' && location.key !== 'default') navigate(-1);
    else navigate(ordersPath(invoice, bill), { replace: true });
  };
  const leaveTo = state.from === '/tables' ? '/tables' : '/orders';
  const leave = () => {
    useRootStore.getState().clearSelectedOrder();
    navigate(leaveTo, { replace: true });
  };
  const leaveLabel = t(leaveTo === '/tables' ? 'payment.back_to_tables' : 'payment.back_to_orders');

  const nextOrder = (variant: 'default' | 'outline') => (
    <div className="flex flex-wrap justify-center gap-3 pt-3">
      <Button variant="outline" size="xl" onClick={leave}>{leaveLabel}</Button>
      <Button variant={variant} size="xl" className="min-w-72" onClick={() => navigate('/register', { replace: true })}>{t('payment.new_order')}</Button>
    </div>
  );
  const leftOpen = result !== null && result.leftOpen > 0 && (
    <p
      className="rounded-md border border-warning-tint-border bg-warning-tint px-panelX py-panelY text-lg font-medium text-warning-700"
      data-testid="payment-left-open"
    >
      {t('payment.part_open', { amount: `\u2068${formatCurrency(result.leftOpen)}\u2069` })}
    </p>
  );
  // It may have been this till or another: say which bill, and what to do in both cases.
  if (result?.unconfirmed) {
    const where = bill && (billTableLabel(bill) ?? bill.customer_name ?? bill.customer);
    return (
      <Outcome
        icon={<AlertTriangle className="h-16 w-16 text-warning" aria-hidden="true" />}
        title={t('payment.paid_unconfirmed')}
      >
        <p className="text-2xl font-semibold">
          {where}
          {result.paid > 0 && (
            <>
              {getActiveDirection() === 'rtl' ? '، ' : ', '}
              <bdi className="tabular-nums">{formatCurrency(result.paid)}</bdi>
            </>
          )}
        </p>
        <p className="text-sm text-muted-foreground" dir="ltr">{invoice}</p>
        {result.paid > 0 && (
          <p className="max-w-xl text-lg font-medium" role="alert">
            {result.change > 0
              ? t('payment.check_other_till_change', { amount: `\u2068${formatCurrency(result.change)}\u2069` })
              : t('payment.check_other_till')}
          </p>
        )}
        {leftOpen}
        {/* Neither button is solid: the advice above is read first. */}
        {nextOrder('outline')}
      </Outcome>
    );
  }
  if (result) {
    return (
      <Outcome
        icon={<CheckCircle2 className="h-16 w-16 text-success" aria-hidden="true" />}
        title={
          result.closedOnline
            ? t('paid_online.closed')
            : result.paid > 0
              ? t('payment.paid_amount', { amount: formatCurrency(result.paid) })
              : t('payment.closed')
        }
      >
        {result.change > 0 && (
          <p className="text-4xl font-semibold" data-testid="payment-change-due">
            {t('payment.change_due_label')} <span dir="ltr" className="tabular-nums">{formatCurrency(result.change)}</span>
          </p>
        )}
        {leftOpen}
        {nextOrder('default')}
      </Outcome>
    );
  }
  if (bill && bill.docstatus !== 0) {
    return (
      <Outcome
        icon={<CheckCircle2 className="h-16 w-16 text-muted-foreground" aria-hidden="true" />}
        title={t('payment.already_closed')}
      >
        <p className="text-sm text-muted-foreground" dir="ltr">{invoice}</p>
        <Button size="lg" onClick={leave}>{leaveLabel}</Button>
      </Outcome>
    );
  }
  if (!bill || !posProfile) {
    return (
      <Shell invoice={invoice} onBack={goBack}>
        <div className="flex flex-1 items-center justify-center">
          {loadError ? <ErrorState description={loadError} onRetry={load} /> : <Spinner message={t('common.loading')} />}
        </div>
      </Shell>
    );
  }
  return (
    <OpenBill
      openedByTap={Boolean(state.from)}
      key={bill.name}
      bill={bill}
      notSent={notSent}
      onDismissNotSent={() => setNotSent([])}
      refreshBill={refreshBill}
      onPaid={onPaid}
      onBack={goBack}
    />
  );
};

export default Payment;
