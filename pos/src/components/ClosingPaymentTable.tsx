import React from 'react';
import { ClosingPaymentSummary } from '../lib/pos-closing-api';
import { Input } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import { t } from '../i18n';
import ClosingDifference from './ClosingDifference';

interface ClosingPaymentTableProps {
  rows: ClosingPaymentSummary[];
  /** Modes the cashier has explicitly entered a closing amount for (see Fix 2). */
  touchedModes: Set<string>;
  /** Modes whose box was emptied again, so they are not counted. */
  emptiedModes?: Set<string>;
  onChange: (modeOfPayment: string, closingAmount: number, emptied: boolean) => void;
  /** Leave out Expected and Difference (display only; values are still computed and submitted). */
  hideExpected?: boolean;
}

const ClosingPaymentTable: React.FC<ClosingPaymentTableProps> = ({
  rows,
  touchedModes,
  emptiedModes,
  onChange,
  hideExpected = false,
}) => {
  const handleClosingAmountChange = (modeOfPayment: string, value: string) => {
    const parsed = parseFloat(value);
    // Clamp to non-negative in JS -- the HTML `min="0"` attribute alone does
    // not stop programmatic or pasted negative input.
    const closingAmount = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
    onChange(modeOfPayment, closingAmount, value === '');
  };

  const th = 'py-3 px-3 text-sm font-semibold text-foreground';
  const td = 'whitespace-nowrap py-2 px-3 text-end text-sm text-muted-foreground';

  return (
    <div className="w-full overflow-x-auto">
      <table className="w-full border-collapse tabular-nums">
        <thead>
          <tr className="border-b border-border">
            <th className={`text-start ${th}`}>{t('pos_closing.payment_mode')}</th>
            <th className={`text-end ${th}`}>{t('pos_closing.opening')}</th>
            {!hideExpected && <th className={`text-end ${th}`}>{t('pos_closing.expected')}</th>}
            <th className={`text-end ${th}`}>{t('pos_closing.closing')}</th>
            {!hideExpected && <th className={`text-end ${th}`}>{t('pos_closing.difference')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            // Positive = overage (cashier has more than expected), negative
            // = shortage. Must match the sign convention used in the submit
            // payload built by POSClosingDialog.handleSubmit.
            const difference = row.closing_amount - row.expected_amount;
            const isCounted =
              touchedModes.has(row.mode_of_payment) && !emptiedModes?.has(row.mode_of_payment);

            return (
              <tr key={row.mode_of_payment} className="border-b border-border">
                <td className="py-2 px-3 text-sm font-medium text-foreground">
                  {row.mode_of_payment}
                </td>
                <td className={td}>{formatCurrency(row.opening_amount)}</td>
                {!hideExpected && <td className={td}>{formatCurrency(row.expected_amount)}</td>}
                <td className="py-2 px-3">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    // A number, not a string: React then leaves "10.0" alone while
                    // "10.05" is being typed instead of rewriting it to "10".
                    value={isCounted ? row.closing_amount : ''}
                    onChange={(e) =>
                      handleClosingAmountChange(row.mode_of_payment, e.target.value)
                    }
                    className="w-full min-w-24 max-lg:w-28 text-end text-lg [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                    size="lg"
                    aria-label={`${t('pos_closing.closing')} ${row.mode_of_payment}`}
                  />
                </td>
                {!hideExpected && (
                  <td className="py-2 px-3 text-end text-sm font-medium">
                    {isCounted ? (
                      <ClosingDifference difference={difference} />
                    ) : (
                      <span className="text-muted-foreground">{t('pos_closing.not_counted')}</span>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default ClosingPaymentTable;
