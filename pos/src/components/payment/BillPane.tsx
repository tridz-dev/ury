import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { Button, cn } from '@ury/ui';
import { t } from '../../i18n';
import { roundMoney } from '../../lib/prepaid';
import type { BillLines } from './bill';
import type { Payment } from './usePayment';

const Row = ({
  label,
  children,
  strong,
  tone,
  testId,
}: {
  label: string;
  children: ReactNode;
  strong?: boolean;
  tone?: 'success';
  testId?: string;
}) => (
  <div
    className={cn(
      'flex justify-between gap-4 text-sm',
      strong && 'text-base font-semibold',
      tone === 'success' && 'text-success-700'
    )}
    data-testid={testId}
  >
    <span>{label}</span>
    <span dir="ltr" className="tabular-nums">{children}</span>
  </div>
);

/** What the guest is paying for. Only the list of dishes scrolls. Below 1024px it folds to one line. */
const BillPane = ({ lines, payment }: { lines: BillLines | null; payment: Payment }) => {
  const [open, setOpen] = useState(false);
  const { totals, prepaid, panelOwnsDiscount, loyaltyDiscount, panelDiscount, isPrepaid } = payment;
  const items = lines?.items ?? [];
  const count = items.reduce((sum, item) => sum + item.qty, 0);
  const itemCount = t(count === 1 ? 'common.item_count_one' : 'common.item_count_other', { count });
  const pointsPaid = totals?.loyalty ?? 0;
  const billTotal = totals ? (totals.bill_total ?? totals.payable + pointsPaid) : 0;
  const adjustment = totals ? roundMoney(billTotal - (totals.subtotal - totals.discount)) : 0;
  const discountShown = totals ? totals.discount || (panelOwnsDiscount ? panelDiscount : 0) : 0;

  return (
    <section
      aria-label={t('payment.bill_heading')}
      className="flex min-h-0 flex-col rounded-lg border border-border bg-card lg:h-full"
    >
      <h2 className="hidden px-panelX pt-panelY text-lg font-semibold lg:block">{t('payment.bill_heading')}</h2>
      <Button
        variant="ghost"
        className="h-12 justify-between px-panelX text-sm lg:hidden"
        aria-expanded={open}
        aria-controls="payment-bill"
        onClick={() => setOpen(!open)}
      >
        <span>{totals ? t('common.items_total', { items: itemCount, amount: formatCurrency(billTotal) }) : itemCount}</span>
        <ChevronDown className={cn('h-5 w-5 transition-transform', open && 'rotate-180')} aria-hidden="true" />
      </Button>
      <div id="payment-bill" className={cn('min-h-0 flex-1 flex-col lg:flex', open ? 'flex' : 'hidden')}>
        <ul className="min-h-0 flex-1 overflow-y-auto px-panelX py-2" data-testid="payment-items">
          {items.map((item) => (
            <li key={item.name} className="flex gap-3 py-1.5 text-sm">
              <span className="min-w-8 shrink-0 tabular-nums text-muted-foreground" dir="ltr">{item.qty} x</span>
              <span className="min-w-0 flex-1 break-words">{item.item_name}</span>
              <span className="shrink-0 tabular-nums" dir="ltr">{formatCurrency(item.amount)}</span>
            </li>
          ))}
        </ul>
        {totals && (
          <div className="space-y-1.5 border-t border-border px-panelX py-panelY">
            {/* The saved bill's tax: wrong while a discount is not saved yet, so hidden then. */}
            {!payment.discountUnsaved &&
              lines?.taxes.map((tax, i) => (
                <Row key={i} label={tax.description}>{formatCurrency(tax.rate)}</Row>
              ))}
            <Row label={t('payment.subtotal')}>{formatCurrency(totals.subtotal)}</Row>
            {discountShown > 0 && (
              <Row
                label={panelOwnsDiscount && loyaltyDiscount ? t('payment.loyalty_points') : t('payment.discount')}
                tone="success"
                testId={panelOwnsDiscount ? 'payment-panel-discount' : 'payment-discount'}
              >
                -{formatCurrency(discountShown)}
              </Row>
            )}
            {adjustment !== 0 && (
              <Row label={t('payment.adjustment')}>
                {adjustment > 0 ? '+' : ''}
                {formatCurrency(adjustment)}
              </Row>
            )}
            {(pointsPaid > 0 || isPrepaid) && billTotal !== totals.subtotal && (
              <Row label={t('payment.bill_total')}>{formatCurrency(billTotal)}</Row>
            )}
            {pointsPaid > 0 && (
              <Row
                label={t('payment.paid_with_points', { label: payment.loyaltyLabel })}
                tone="success"
                testId="payment-loyalty-paid"
              >
                -{formatCurrency(pointsPaid)}
              </Row>
            )}
            {prepaid && isPrepaid && (
              <Row label={t('paid_online.badge')} tone="success" testId="payment-paid-online">
                -{formatCurrency(prepaid.paidOnline)}
              </Row>
            )}
            <Row label={t('payment.total_to_pay')} strong testId="payment-to-pay">
              {formatCurrency(payment.due)}
            </Row>
          </div>
        )}
      </div>
    </section>
  );
};

export default BillPane;
