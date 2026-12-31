import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { cn } from '@ury/ui';
import { t } from '../../i18n';
import type { Prepaid } from '../../lib/prepaid';

/** Tells the cashier what was already paid online and what is left to do. */
const PrepaidNotice = ({
  prepaid,
  justPaid = false,
  className,
}: {
  prepaid: Prepaid;
  /** It arrived while the cashier was about to take payment. */
  justPaid?: boolean;
  className?: string;
}) => {
  if (prepaid.state === 'none') return null;
  const paid = formatCurrency(prepaid.paidOnline);
  const { icon: Icon, tone, title, help } = {
    covered: {
      icon: CheckCircle2,
      tone: 'border-success-tint-border bg-success-tint text-success-700',
      title: t('paid_online.nothing_to_collect', { amount: paid }),
      help: t('paid_online.close_help'),
    },
    part: {
      icon: Info,
      tone: 'border-warning-tint-border bg-warning-tint text-warning-700',
      title: t('paid_online.partial', { paid, left: formatCurrency(prepaid.toCollect) }),
      help: null,
    },
    over: {
      icon: AlertTriangle,
      tone: 'border-warning-tint-border bg-warning-tint text-warning-700',
      title: t('paid_online.refund', { refund: formatCurrency(prepaid.toRefund) }),
      help: t('paid_online.over_help', { paid, total: formatCurrency(prepaid.paidOnline - prepaid.toRefund) }),
    },
  }[prepaid.state];

  return (
    <div
      role="status"
      data-testid={`prepaid-${prepaid.state}`}
      className={cn('mb-6 flex items-start gap-3 rounded-lg border px-panelX py-panelY', tone, className)}
    >
      <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div className="space-y-1">
        {justPaid && <p className="text-sm font-medium">{t('paid_online.just_paid')}</p>}
        <p className="text-base font-semibold">{title}</p>
        {help && <p className="text-sm">{help}</p>}
      </div>
    </div>
  );
};

export default PrepaidNotice;
