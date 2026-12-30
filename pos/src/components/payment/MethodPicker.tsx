import { Banknote, Check, CreditCard, Landmark, Smartphone, Wallet, type LucideIcon } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { Button, cn, Input } from '@ury/ui';
import { t } from '../../i18n';
import { nextNotes } from './bill';
import type { Payment } from './usePayment';

const ICONS: Array<[RegExp, LucideIcon]> = [
  [/cash/i, Banknote],
  [/card|credit|debit|visa|master/i, CreditCard],
  [/bank|transfer|wire|cheque/i, Landmark],
  [/upi|qr|phone|mobile|pay/i, Smartphone],
];
const iconFor = (mode: string) => ICONS.find(([pattern]) => pattern.test(mode))?.[1] ?? Wallet;

/** One tile per method: a tap puts the whole amount on it. Cash also takes the amount received. */
const MethodPicker = ({ payment }: { payment: Payment }) => {
  const { paymentModes, mode, split, due } = payment;
  const disabled = !payment.totals || payment.working !== null;

  return (
    <div className="space-y-3">
      {split ? (
        <div className="space-y-2" data-testid="payment-split">
          {paymentModes.map((id, i) => (
            <div key={id} className="flex items-center gap-3">
              <label htmlFor={`split-${i}`} className="w-32 shrink-0 break-words text-sm font-medium">{id}</label>
              <Input
                id={`split-${i}`}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                size="lg"
                dir="ltr"
                className="min-w-0 flex-1 tabular-nums"
                placeholder={t('payment.amount_placeholder')}
                value={payment.splitAmounts[id] ?? ''}
                onChange={(e) => payment.setSplitAmount(id, e.target.value)}
                disabled={disabled}
              />
              <Button
                variant="outline"
                className="h-12"
                onClick={() => payment.restHere(id)}
                disabled={disabled}
                aria-label={`${t('payment.rest_here')}: ${id}`}
              >
                {t('payment.rest_here')}
              </Button>
            </div>
          ))}
          <div className="flex justify-between text-sm font-medium" data-testid="payment-remaining">
            <span>{t('payment.remaining')}</span>
            <span dir="ltr" className="tabular-nums">{formatCurrency(payment.remaining)}</span>
          </div>
        </div>
      ) : (
        <div
          role="radiogroup"
          aria-label={t('payment.payment_methods')}
          className="grid grid-cols-2 gap-2 lg:grid-cols-3"
        >
          {paymentModes.map((id) => {
            const Icon = iconFor(id);
            const selected = id === mode;
            return (
              <Button
                key={id}
                variant="outline"
                role="radio"
                aria-checked={selected}
                disabled={disabled}
                onClick={() => payment.chooseMode(id)}
                className={cn(
                  'h-16 justify-start gap-2 whitespace-normal px-3 text-start text-sm leading-tight',
                  selected && 'border-primary bg-primary-tint text-primary hover:border-primary hover:bg-primary-tint hover:text-primary'
                )}
              >
                <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span className="line-clamp-2 min-w-0 flex-1 break-words">{id}</span>
                {selected && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
              </Button>
            );
          })}
        </div>
      )}

      {paymentModes.length > 1 && (
        <Button variant="link" className="h-11 px-0" onClick={() => payment.setSplit(!split)} disabled={disabled}>
          {split ? t('payment.single_method') : t('payment.split')}
        </Button>
      )}

      {!split && payment.isCash && (
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <label htmlFor="cash-received" className="w-32 shrink-0 text-sm font-medium">{t('payment.cash_received')}</label>
            <Input
              id="cash-received"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              size="lg"
              dir="ltr"
              className="min-w-0 flex-1 text-lg font-semibold tabular-nums"
              value={payment.cashReceived}
              onChange={(e) => payment.setCashReceived(e.target.value)}
              onFocus={(e) => e.target.select()}
              disabled={disabled}
            />
          </div>
          <div className="grid grid-cols-4 gap-2">
            <Button variant="outline" className="h-11" onClick={() => payment.setCashReceived(null)} disabled={disabled}>
              {t('payment.exact')}
            </Button>
            {nextNotes(due).map((note) => (
              <Button
                key={note}
                variant="outline"
                className="h-11 tabular-nums"
                onClick={() => payment.setCashReceived(String(note))}
                disabled={disabled}
              >
                {note.toLocaleString('en')}
              </Button>
            ))}
          </div>
        </div>
      )}

      {(payment.change > 0 || (!split && payment.isCash)) && (
        <div className="flex items-baseline justify-between" data-testid="payment-change">
          <span className="text-sm font-medium">{t('payment.change_due_label')}</span>
          <span dir="ltr" className="text-lg font-semibold tabular-nums">{formatCurrency(payment.change)}</span>
        </div>
      )}
    </div>
  );
};

export default MethodPicker;
