import { formatCurrency } from '@ury/core';
import { t } from '../i18n';

/** Counted minus expected: coloured only when something is wrong. */
export default function ClosingDifference({ difference }: { difference: number }) {
  if (difference < -0.001) {
    return (
      <span className="whitespace-nowrap text-destructive">
        {t('pos_closing.short', { amount: formatCurrency(-difference) })}
      </span>
    );
  }
  if (difference > 0.001) {
    return (
      <span className="whitespace-nowrap text-warning">
        {t('pos_closing.over', { amount: formatCurrency(difference) })}
      </span>
    );
  }
  return <span className="whitespace-nowrap text-foreground">{formatCurrency(0)}</span>;
}
