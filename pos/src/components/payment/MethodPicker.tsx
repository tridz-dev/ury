import { useState } from 'react';
import { AlertTriangle, Banknote, Check, CreditCard, Landmark, Smartphone, Wallet, type LucideIcon } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { Button, cn, Input, selectedClass } from '@ury/ui';
import { t } from '../../i18n';
import { CustomerPicker } from '../CustomerPicker';
import SideSheet from '../common/SideSheet';
import { nextNotes } from './bill';
import { RowAction } from './ExtraRow';
import SectionTitle from '../common/SectionTitle';
import type { Payment } from './usePayment';

const ICONS: Array<[RegExp, LucideIcon]> = [
  [/card|credit|debit|visa|master/i, CreditCard],
  [/bank|transfer|wire|cheque/i, Landmark],
  [/upi|qr|phone|mobile|pay/i, Smartphone],
];
const iconFor = (mode: string, cash: boolean) => cash ? Banknote : ICONS.find(([pattern]) => pattern.test(mode))?.[1] ?? Wallet;

/** One method for all of it, or an amount for each. */
const SplitAction = ({ payment }: { payment: Payment }) => {
  const { paymentModes, split } = payment;
  if (paymentModes.length < 2) return null;
  return (
    <RowAction
      onClick={() => payment.setSplit(!split)}
      disabled={!payment.totals || payment.working !== null}
      label={split ? undefined : t('payment.split')}
    >
      {split ? t('payment.single_method') : t('payment.split_action')}
    </RowAction>
  );
};

/** Stays selected under the pointer: the outline button changes colour on hover. */
const SELECTED = `${selectedClass} hover:border-primary hover:bg-primary-tint hover:text-primary`;

const Outcome = ({ label, amount, testId, short }: { label: string; amount: number; testId: string; short?: boolean }) => (
  <div className={cn('flex w-full items-center justify-between', short && 'text-warning-700')} data-testid={testId}>
    <span className="text-sm font-medium">{label}</span>
    <span dir="ltr" className="text-2xl font-bold leading-none tabular-nums">{formatCurrency(amount)}</span>
  </div>
);

/** One tile per method: a tap puts the whole amount on it. Cash also takes the amount received. */
const MethodPicker = ({ payment }: { payment: Payment }) => {
  const { paymentModes, cashModes, mode, split, due } = payment;
  const disabled = !payment.totals || payment.working !== null;
  const [choosing, setChoosing] = useState(false);
  const { owes } = payment;
  // The picker shows the chosen one only while the bill is still theirs.
  const chosen = payment.picked?.id === payment.customer ? payment.picked : null;
  // Points on the bill belong to its customer.
  const fixed = (payment.totals?.loyalty ?? 0) > 0 || payment.loyaltyDiscount;
  // Currency and figure stay on one line.
  const amount = `\u2068${formatCurrency(payment.remaining).replace(/ /g, '\u00a0')}\u2069`;

  return (
    <div className="space-y-2 xl:space-y-3">
      <SectionTitle icon={Wallet} action={<SplitAction payment={payment} />}>
        {t('payment.payment_methods')}
      </SectionTitle>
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
        </div>
      ) : (
        <div
          role="radiogroup"
          aria-label={t('payment.payment_methods')}
          className="grid grid-cols-2 gap-2 lg:grid-cols-3"
        >
          {paymentModes.map((id) => {
            const Icon = iconFor(id, cashModes.includes(id));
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
                  'h-14 justify-start gap-3 whitespace-normal border-hair2 bg-card px-3 text-start text-sm font-semibold leading-tight',
                  selected && SELECTED
                )}
              >
                <span
                  className={cn(
                    'flex h-9 w-9 shrink-0 items-center justify-center rounded-md',
                    selected ? 'bg-card text-primary' : 'bg-muted text-muted-foreground'
                  )}
                  aria-hidden="true"
                >
                  <Icon className="h-5 w-5" />
                </span>
                <span className="line-clamp-2 min-w-0 flex-1 break-words">{id}</span>
                {selected && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
              </Button>
            );
          })}
        </div>
      )}

      {!split && payment.isCash && !payment.totalsFailed && (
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
            <Button
              variant="outline"
              size="lg"
              className={cn(payment.cashIsExact && SELECTED)}
              aria-pressed={payment.cashIsExact}
              onClick={() => payment.setCashReceived(null)}
              disabled={disabled}
            >
              {t('payment.exact')}
            </Button>
            {nextNotes(due).map((note) => {
              const selected = !payment.cashIsExact && Number(payment.cashReceived) === note;
              return (
                <Button
                  key={note}
                  variant="outline"
                  size="lg"
                  className={cn('tabular-nums', selected && SELECTED)}
                  aria-pressed={selected}
                  onClick={() => payment.setCashReceived(String(note))}
                  disabled={disabled}
                >
                  {note.toLocaleString('en')}
                </Button>
              );
            })}
          </div>
        </div>
      )}

      {/* Always the same height, so nothing below it moves while the cashier types. */}
      {!payment.totalsFailed && (
        <div className="flex min-h-8 items-center justify-between" role="status">
          {payment.remaining > 0 ? (
            <Outcome label={t('payment.still_to_pay_label')} amount={payment.remaining} testId="payment-remaining" short />
          ) : (
            payment.change > 0 && (
              <Outcome label={t('payment.change_due_label')} amount={payment.change} testId="payment-change" />
            )
          )}
        </div>
      )}

      {(payment.partPayment || payment.partNeedsCustomer) && (
        <div
          className="flex items-center gap-2 rounded-md border border-warning-tint-border bg-warning-tint px-3 py-2 text-sm font-medium text-warning-700"
          data-testid="payment-part"
        >
          <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
          <p role="status" className="min-w-0 flex-1">
            {payment.partNeedsCustomer
              ? t('payment.part_needs_customer', { amount })
              : owes
                ? t('payment.part_owed_by', { amount, name: `\u2068${owes}\u2069` })
                : t('payment.part_left_open', { amount })}
          </p>
          {!fixed && (payment.partNeedsCustomer || owes) && (
            <Button
              variant="outline"
              size="touch"
              className={cn(
                'shrink-0',
                payment.partNeedsCustomer
                  ? 'border-primary bg-card font-semibold text-primary hover:border-primary hover:bg-primary-tint hover:text-primary'
                  : 'text-foreground'
              )}
              onClick={() => setChoosing(true)}
              disabled={disabled}
              data-testid="payment-customer"
            >
              {t(owes ? 'common.change' : 'payment.choose_customer')}
            </Button>
          )}
        </div>
      )}
      <SideSheet open={choosing} onClose={() => setChoosing(false)} title={t('payment.choose_customer')}>
        <CustomerPicker
          value={chosen}
          onChange={(next) => {
            payment.pickCustomer(next);
            if (next) setChoosing(false);
          }}
        />
      </SideSheet>
    </div>
  );
};

export default MethodPicker;
