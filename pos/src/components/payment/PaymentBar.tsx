import { Loader2 } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { Button, Checkbox, cn } from '@ury/ui';
import { t } from '../../i18n';
import ErrorBox from './ErrorBox';
import type { Payment } from './usePayment';

/** The one line beside the button: why it is disabled, or what to know while it works. */
const statusOf = (payment: Payment): string | null => {
  if (payment.working) {
    return `${payment.slow ? `${t('payment.still_working')} ` : ''}${t('payment.do_not_close')}`;
  }
  if (!payment.mayBill) return t('payment.not_allowed');
  if (payment.totalsFailed) return null; // said with the error
  if (!payment.totals || !payment.prepaid) return t('payment.updating_total');
  if (payment.prepaid.state === 'over') return null; // said in the notice
  if (payment.printed) return t('success.printed');
  if (payment.overWithoutCash > 0) {
    return t('payment.only_cash_over', { amount: formatCurrency(payment.overWithoutCash) });
  }
  if (payment.partPayment) return null; // said with the amounts
  if (payment.remaining > 0) return t('payment.still_to_pay', { amount: formatCurrency(payment.remaining) });
  return null;
};

/** Always on screen: errors, printing and the one main button. */
const PaymentBar = ({ payment, narrow }: { payment: Payment; narrow: boolean }) => {
  const { working, prepaid, error } = payment;
  const over = prepaid?.state === 'over';
  const printFirst = payment.mustPrintFirst && !over;
  // Nothing to collect: closing is the second step, in its own place, so both steps show from the start.
  const twoSteps = printFirst && payment.nothingToCollect && working === null;
  const mainLabel =
    payment.nothingToCollect || payment.nothingDue || over
      ? t('paid_online.close_bill')
      : payment.partPayment
        ? t('payment.part_pay_button', { amount: formatCurrency(payment.entered) })
      : payment.due > 0
        ? t('payment.pay_button', { amount: formatCurrency(payment.due) })
        : t('orders.pay');

  return (
    <div className="shrink-0 border-t border-border bg-card">
      <div className={cn('mx-auto w-full px-page-x', narrow ? 'max-w-screen-sm' : 'max-w-screen-xl')}>
        {(error || payment.totalsFailed) && (
          <div className="pt-3">
            <ErrorBox
              actions={
                payment.totalsFailed ? (
                  <Button variant="outline" size="touch" className="text-foreground" onClick={payment.retryTotals}>{t('common.try_again')}</Button>
                ) : (
                  payment.printFailed && (
                    <Button variant="outline" size="touch" className="text-foreground" onClick={payment.printBill} disabled={working !== null}>
                      {t('payment.try_print_again')}
                    </Button>
                  )
                )
              }
            >
              {error ?? t('payment.total_load_failed')}
            </ErrorBox>
          </div>
        )}
        <div className="flex items-center justify-between gap-grid-gap py-3">
          {payment.printOptional && payment.mayBill && !over && working === null && (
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
              {/* The button under the finger has changed: say what it does now. */}
              {payment.printed && payment.canPay && <span className="sr-only">. {mainLabel}</span>}
            </div>
            {payment.mayBill && twoSteps && (
              <>
                <Button size="xl" variant="accent" className="min-w-48" onClick={payment.printBill}>
                  <span className="me-1 tabular-nums">1</span> {t('payment.print_bill')}
                </Button>
                <Button size="xl" variant="outline" className="min-w-48" disabled>
                  <span className="me-1 tabular-nums">2</span> {mainLabel}
                </Button>
              </>
            )}
            {payment.mayBill && !twoSteps && (
              <Button
                size="xl"
                variant="accent"
                className="min-w-64 font-semibold shadow-md"
                onClick={printFirst ? payment.printBill : payment.pay}
                disabled={printFirst ? working !== null : !payment.canPay}
              >
                {working !== null && <Loader2 className="me-2 h-5 w-5 animate-spin" aria-hidden="true" />}
                {working !== null
                  ? t('payment.processing')
                  : printFirst
                    ? t('payment.print_bill')
                    : mainLabel}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default PaymentBar;
