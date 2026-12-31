import { Fragment, type ReactNode } from 'react';
import { formatCurrency } from '@ury/core';
import { cn } from '@ury/ui';
import { getActiveDirection, t } from '../i18n';
import type { ShiftPeople } from '../lib/pos-closing-api';

/** Under the counts: money others took or gave back on this shift, and its cancelled bills. The totals do not change. */
const ClosingPeople = ({ people, hideAmounts }: { people: ShiftPeople | null; hideAmounts: boolean }) => {
  if (!people) return <p role="status" className="mt-3 text-sm text-muted-foreground">{t('pos_closing.people_unknown')}</p>;

  const comma = getActiveDirection() === 'rtl' ? '، ' : ', ';
  // Each method and amount is isolated, so an amount stays with its method in Arabic too.
  const sums = (payments: ShiftPeople['taken'][number]['payments']) =>
    payments.map((row, index) => (
      <Fragment key={row.mode_of_payment}>
        {index > 0 && comma}
        <bdi className="whitespace-nowrap">
          {row.mode_of_payment}
          {!hideAmounts && <> <bdi>{formatCurrency(row.amount)}</bdi></>}
        </bdi>
      </Fragment>
    ));
  const money: [string, ReactNode][] = [
    ...people.taken.map((person): [string, ReactNode] => [t('pos_closing.taken_by', { name: person.full_name }), sums(person.payments)]),
    ...people.given_back.map((person): [string, ReactNode] => [t('pos_closing.given_back_by', { name: person.full_name }), sums(person.payments)]),
  ];

  return (
    <>
      {money.length > 0 && (
        <dl data-testid="closing-taken-by" className="mt-3 space-y-1 text-sm tabular-nums">
          {money.map(([label, value]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-4">
              <dt className="text-foreground">{label}</dt>
              <dd className="font-medium text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {people.cancelled.length > 0 && (
        <section aria-label={t('pos_closing.cancelled_bills')} className="mt-3 border-t border-border pt-3 text-sm tabular-nums">
          <h3 className="font-medium text-foreground">{t('pos_closing.cancelled_bills')}</h3>
          <p className="text-muted-foreground">{t('pos_closing.cancelled_not_included')}</p>
          <ul className="mt-1 space-y-1">
            {people.cancelled.map((bill) => (
              <li key={bill.name} className="flex flex-wrap justify-between gap-x-4">
                <span className="text-foreground">
                  <bdi>{bill.name}</bdi>{comma}<bdi>{bill.full_name}</bdi>
                </span>
                <span className={cn('font-medium', bill.after_payment ? 'text-warning-700' : 'text-muted-foreground')}>
                  {t(bill.after_payment ? 'pos_closing.cancelled_after_payment' : 'pos_closing.cancelled_before_closing')}
                  {bill.methods.map((method) => <Fragment key={method}>{comma}<bdi>{method}</bdi></Fragment>)}
                  {!hideAmounts && <> <bdi>{formatCurrency(bill.amount)}</bdi></>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
};

export default ClosingPeople;
