import { Loader2 } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { Button, Checkbox } from '@ury/ui';
import { t } from '../../i18n';
import type { Payment } from './usePayment';

/** The one line beside the button: why it is disabled, or what to know while it works. */
const statusOf = (payment: Payment): string | null => {
  if (payment.working) return t('payment.do_not_close');
  if (!payment.mayBill) return t('payment.not_allowed');
  if (payment.totalsFailed) return null; // said with the error
  if (!payment.totals || !payment.prepaid) return t('payment.updating_total');
  if (payment.prepaid.state === 'over') return t('paid_online.refund_first');
  if (payment.mustPrintFirst) return t('payment.print_before');
  if (payment.remaining > 0) return t('payment.still_to_pay', { amount: formatCurrency(payment.remaining) });
  return null;
};

/** Always on screen: errors, printing and the one main button. */
const PaymentBar = ({ payment }: { payment: Payment }) => {
  const { working, prepaid, error } = payment;
  const printFirst = payment.mustPrintFirst && prepaid?.state !== 'over';

  return (
    <div className="shrink-0 border-t border-border bg-card">
      <div className="mx-auto w-full max-w-screen-xl px-page-x">
        {(error || payment.totalsFailed) && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3" role="alert">
            <p className="min-w-0 flex-1 text-sm font-medium text-destructive">{error ?? t('payment.total_load_failed')}</p>
            {payment.totalsFailed && (
              <Button variant="outline" className="h-11" onClick={payment.retryTotals}>{t('common.try_again')}</Button>
            )}
            {payment.printFailed && !payment.totalsFailed && (
              <Button variant="outline" className="h-11" onClick={payment.printBill} disabled={working !== null}>
                {t('payment.try_print_again')}
              </Button>
            )}
          </div>
        )}
        <div className="flex items-center justify-between gap-grid-gap py-3">
          {payment.printOptional && payment.mayBill && working === null && (
            <label className="flex min-h-12 shrink-0 cursor-pointer select-none items-center gap-3 text-sm font-medium">
              <Checkbox
                checked={payment.printWithPayment}
                onChange={(e) => payment.setPrintWithPayment(e.target.checked)}
              />
              {t('payment.print_bill')}
            </label>
          )}
          <div className="flex min-h-12 flex-1 items-center justify-end gap-grid-gap">
            <div className="text-end text-sm font-medium text-muted-foreground" role="status">
              {payment.loyaltyOpen ? (
                <span className="text-warning-700" data-testid="pay-loyalty-hint">{t('payment.finish_loyalty')}</span>
              ) : (
                statusOf(payment)
              )}
            </div>
            {payment.mayBill && (
              <Button
                size="lg"
                className="min-w-64"
                onClick={printFirst ? payment.printBill : payment.pay}
                disabled={printFirst ? working !== null : !payment.canPay}
              >
                {working !== null && <Loader2 className="me-2 h-5 w-5 animate-spin" aria-hidden="true" />}
                {working !== null
                  ? t('payment.processing')
                  : printFirst
                    ? t('payment.print_bill')
                    : payment.nothingToCollect || payment.nothingDue
                      ? t('paid_online.close_bill')
                      : payment.due > 0
                        ? t('payment.pay_button', { amount: formatCurrency(payment.due) })
                        : t('orders.pay')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default PaymentBar;
