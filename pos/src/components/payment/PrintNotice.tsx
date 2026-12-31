import { Printer } from 'lucide-react';
import { Button, cn } from '@ury/ui';
import { t } from '../../i18n';
import type { Payment } from './usePayment';

/** One line about the paper: it must be printed first, or the printed bill shows an old total. The latter does not hold up Pay. */
const PrintNotice = ({ payment, className }: { payment: Payment; className?: string }) => {
  const { mustPrintFirst, paperOutdated, discountUnsaved, printWithPayment } = payment;
  if (!mustPrintFirst && !paperOutdated) return null;

  // Only the payment saves a discount entered here, so a print before it would show the old total again.
  const withPayment = !mustPrintFirst && discountUnsaved && printWithPayment;
  const text = mustPrintFirst
    ? t('payment.print_first')
    : withPayment
      ? t('payment.prints_when_paying')
      : t('payment.total_changed_print');

  return (
    <div
      className={cn(
        'flex min-h-12 items-center gap-2 rounded-md px-3 text-sm font-medium',
        mustPrintFirst ? 'bg-muted' : 'bg-warning-tint text-warning-700',
        className
      )}
      role={mustPrintFirst ? undefined : 'status'}
      data-testid={mustPrintFirst ? 'print-first' : 'print-again'}
    >
      <Printer className="h-5 w-5 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1">{text}</p>
      {!mustPrintFirst && !withPayment && (
        <Button
          variant="outline"
          size="touch"
          className="my-1 shrink-0 text-foreground"
          onClick={discountUnsaved ? () => payment.setPrintWithPayment(true) : payment.printBill}
          disabled={payment.working !== null}
        >
          {discountUnsaved ? t('payment.print_when_paying') : t('payment.print_again')}
        </Button>
      )}
    </div>
  );
};

export default PrintNotice;
