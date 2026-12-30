import React, { useState } from 'react';
import { ClosingPaymentSummary } from '../lib/pos-closing-api';
import { Input } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import { cn } from '@ury/ui';
import { t } from '../i18n';

interface ClosingPaymentTableProps {
  rows: ClosingPaymentSummary[];
  /** Modes the cashier has explicitly entered a closing amount for (see Fix 2). */
  touchedModes: Set<string>;
  onChange: (modeOfPayment: string, closingAmount: number) => void;
  /** Mask Expected and Difference (display only; values are still computed and submitted). */
  hideExpected?: boolean;
}

const ClosingPaymentTable: React.FC<ClosingPaymentTableProps> = ({
  rows,
  touchedModes,
  onChange,
  hideExpected = false,
}) => {
  // Modes whose box was emptied again: not counted, although it was typed in once.
  const [emptied, setEmptied] = useState<Set<string>>(new Set());

  const handleClosingAmountChange = (modeOfPayment: string, value: string) => {
    setEmptied((prev) => {
      const next = new Set(prev);
      if (value === '') next.add(modeOfPayment);
      else next.delete(modeOfPayment);
      return next;
    });
    const parsed = parseFloat(value);
    // Clamp to non-negative in JS -- the HTML `min="0"` attribute alone does
    // not stop programmatic or pasted negative input.
    const closingAmount = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
    onChange(modeOfPayment, closingAmount);
  };

  return (
    <div className="w-full overflow-x-auto">
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-border bg-muted">
            <th className="text-start py-3 px-4 font-semibold text-foreground">
              {t('pos_closing.payment_mode')}
            </th>
            <th className="text-end py-3 px-4 font-semibold text-foreground">
              {t('pos_closing.opening')}
            </th>
            <th className="text-end py-3 px-4 font-semibold text-foreground">
              <span
                title={t('pos_closing.help_expected')}
                className="inline-flex items-center gap-1 cursor-help"
              >
                {t('pos_closing.expected')}
                <span
                  aria-hidden="true"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-border text-[10px] leading-none text-muted-foreground"
                >
                  i
                </span>
              </span>
            </th>
            <th className="text-center py-3 px-4 font-semibold text-foreground">
              <span
                title={t('pos_closing.help_closing')}
                className="inline-flex items-center gap-1 cursor-help"
              >
                {t('pos_closing.closing')}
                <span
                  aria-hidden="true"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-border text-[10px] leading-none text-muted-foreground"
                >
                  i
                </span>
              </span>
            </th>
            <th className="text-end py-3 px-4 font-semibold text-foreground">
              <span
                title={t('pos_closing.help_difference')}
                className="inline-flex items-center gap-1 cursor-help"
              >
                {t('pos_closing.difference')}
                <span
                  aria-hidden="true"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-border text-[10px] leading-none text-muted-foreground"
                >
                  i
                </span>
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            // Positive = overage (cashier has more than expected), negative
            // = shortage. Must match the sign convention used in the submit
            // payload built by POSClosingDialog.handleSubmit.
            const difference = row.closing_amount - row.expected_amount;
            const hasDifference = Math.abs(difference) > 0.001;
            const isTouched = touchedModes.has(row.mode_of_payment);
            const isCounted = isTouched && !emptied.has(row.mode_of_payment);

            return (
              <tr
                key={row.mode_of_payment}
                className={cn(
                  'border-b border-border hover:bg-muted transition-colors',
                  !isTouched && 'bg-warning-tint'
                )}
              >
                <td className="py-3 px-4 text-foreground font-medium">
                  {row.mode_of_payment}
                </td>
                <td className="py-3 px-4 text-end text-muted-foreground">
                  {formatCurrency(row.opening_amount)}
                </td>
                <td className="py-3 px-4 text-end text-muted-foreground">
                  {hideExpected ? '—' : formatCurrency(row.expected_amount)}
                </td>
                <td className="py-3 px-4">
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={row.closing_amount > 0 ? String(row.closing_amount) : ''}
                    onChange={(e) =>
                      handleClosingAmountChange(row.mode_of_payment, e.target.value)
                    }
                    placeholder="0.00"
                    className={cn('w-full text-center', !isTouched && 'border-warning')}
                    size="lg"
                    aria-label={`${t('pos_closing.closing')} ${row.mode_of_payment}`}
                  />
                </td>
                <td
                  className={cn(
                    'py-3 px-4 text-end font-medium',
                    hideExpected || !isCounted
                      ? 'text-muted-foreground'
                      : hasDifference
                        ? 'text-destructive'
                        : 'text-success'
                  )}
                >
                  {hideExpected
                    ? '—'
                    : isCounted
                      ? formatCurrency(difference)
                      : t('pos_closing.not_counted')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default ClosingPaymentTable;
