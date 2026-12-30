import { useState } from 'react';
import { Input } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import { t } from '../i18n';
import type { POSOpeningPayment } from '../lib/pos-opening-api';

interface POSOpeningPaymentTableProps {
  payments: POSOpeningPayment[];
  onChange: (payments: POSOpeningPayment[]) => void;
  readOnly?: boolean;
  disabled?: boolean;
}

const POSOpeningPaymentTable = ({
  payments,
  onChange,
  readOnly = false,
  disabled = false,
}: POSOpeningPaymentTableProps) => {
  // Whether each box holds something typed, so a typed "0" or "0.0" is not wiped.
  const [typed, setTyped] = useState<Record<string, boolean>>({});

  const handleAmountChange = (mode: string, value: string) => {
    setTyped((prev) => ({ ...prev, [mode]: value !== '' }));
    const parsed = value === '' ? 0 : parseFloat(value);
    const amount = Number.isNaN(parsed) ? 0 : Math.max(0, parsed);

    const nextPayments = payments.map((payment) =>
      payment.mode_of_payment === mode
        ? { ...payment, opening_amount: amount }
        : payment
    );

    onChange(nextPayments);
  };

  const total = payments.reduce((sum, payment) => sum + (payment.opening_amount || 0), 0);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {t('pos_opening.opening_balance_help')}
      </p>

      <div className="border border-border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted">
            <tr>
              <th className="text-start font-medium text-foreground px-4 py-3">
                {t('pos_opening.mode_of_payment')}
              </th>
              <th className="text-end font-medium text-foreground px-4 py-3 w-44">
                {t('pos_opening.opening_amount')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {payments.map((payment) => (
              <tr key={payment.mode_of_payment}>
                <td className="px-4 py-3 text-foreground">
                  {payment.mode_of_payment}
                </td>
                <td className="px-4 py-3">
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={
                      (typed[payment.mode_of_payment] ?? payment.opening_amount > 0)
                        ? payment.opening_amount
                        : ''
                    }
                    onChange={(e) => handleAmountChange(payment.mode_of_payment, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === '-' || e.key === 'Minus') {
                        e.preventDefault();
                      }
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData.getData('text');
                      if (/-/.test(pasted)) {
                        e.preventDefault();
                      }
                    }}
                    disabled={disabled || readOnly}
                    className="text-end text-lg [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                    size="lg"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex justify-between items-center text-sm px-1">
        <span className="font-medium text-foreground">
          {t('pos_opening.total_opening_balance')}
        </span>
        <span className="font-semibold text-foreground">
          {formatCurrency(total)}
        </span>
      </div>
    </div>
  );
};

export default POSOpeningPaymentTable;
