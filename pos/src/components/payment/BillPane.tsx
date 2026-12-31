import { useState, type ReactNode } from 'react';
import { ChevronDown, ReceiptText } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { Button, cn, surfaceClass } from '@ury/ui';
import SectionTitle from '../common/SectionTitle';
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
  className,
}: {
  label: string;
  children: ReactNode;
  strong?: boolean;
  tone?: 'success';
  testId?: string;
  className?: string;
}) => (
  <div
    className={cn(
      'flex justify-between gap-4 text-sm',
      strong && 'text-lg font-bold',
      tone === 'success' && 'text-success-700',
      !strong && !tone && 'text-muted-foreground',
      className
    )}
    data-testid={testId}
  >
    <span>{label}</span>
    <span dir="ltr" className="tabular-nums">{children}</span>
  </div>
);

/**
 * What the guest is paying for. Only the list of dishes scrolls. Below 1024px it folds to one line.
 * `full`: it has the page to itself, so all of it shows and the page scrolls.
 */
const BillPane = ({ lines, payment, full = false }: { lines: BillLines | null; payment: Payment; full?: boolean }) => {
  const [open, setOpen] = useState(false);
  const { totals, prepaid, panelOwnsDiscount, loyaltyDiscount, panelDiscount, isPrepaid } = payment;
  const items = lines?.items ?? [];
  const count = items.reduce((sum, item) => sum + item.qty, 0);
  const itemCount = t(count === 1 ? 'common.item_count_one' : 'common.item_count_other', { count });
  const pointsPaid = totals?.loyalty ?? 0;
  const billTotal = totals ? (totals.bill_total ?? totals.payable + pointsPaid) : 0;
  const adjustment = totals ? roundMoney(billTotal - (totals.subtotal - totals.discount)) : 0;
  // Taxes on top are listed only while they add up to the server's total before discount, which includes them.
  const added = lines?.addedTaxes ?? [];
  const taxesAddUp =
    totals !== null &&
    lines !== null &&
    added.length > 0 &&
    roundMoney(added.reduce((sum, tax) => sum + tax.amount, lines.subtotal)) === roundMoney(totals.subtotal);
  const discountShown = totals ? totals.discount || (panelOwnsDiscount ? panelDiscount : 0) : 0;
  // Part of the bill already paid: the total and what is left to pay are then two figures, and the tax is in the first.
  const showBillTotal = pointsPaid > 0 || isPrepaid;
  const showSubtotal = taxesAddUp || discountShown > 0 || adjustment !== 0;
  // From the saved bill: wrong while a discount is not saved yet, so hidden then.
  const includedTaxes = payment.discountUnsaved
    ? null
    : lines?.includedTaxes.map((tax) => (
        <div
          key={tax.description}
          className="flex justify-between gap-4 text-sm text-muted-foreground"
          data-testid="payment-tax-included"
        >
          <span>{t('payment.includes_tax', { tax: tax.description })}</span>
          <span dir="ltr" className="tabular-nums">{formatCurrency(tax.amount)}</span>
        </div>
      ));

  return (
    <section
      aria-label={t('payment.bill_heading')}
      className={cn(surfaceClass, 'flex min-h-0 flex-col overflow-hidden', !full && 'lg:h-full')}
    >
      <SectionTitle
        icon={ReceiptText}
        className={cn('border-b border-hair px-panelX py-2', !full && 'hidden lg:flex')}
        action={lines && <span className="text-13 text-muted-foreground">{itemCount}</span>}
      >
        {t('payment.bill_heading')}
      </SectionTitle>
      <Button
        variant="ghost"
        className={cn('h-12 justify-between px-panelX text-sm lg:hidden', full && 'hidden')}
        aria-expanded={open}
        aria-controls="payment-bill"
        onClick={() => setOpen(!open)}
      >
        <span>{totals ? t('common.items_total', { items: itemCount, amount: formatCurrency(billTotal) }) : itemCount}</span>
        <ChevronDown className={cn('h-5 w-5 transition-transform', open && 'rotate-180')} aria-hidden="true" />
      </Button>
      <div id="payment-bill" className={cn('min-h-0 flex-1 flex-col lg:flex', open || full ? 'flex' : 'hidden')}>
        <ul className="min-h-0 flex-1 overflow-y-auto px-panelX py-2" data-testid="payment-items">
          {items.map((item) => (
            <li key={item.name} className="flex gap-3 py-1.5 text-sm">
              <span className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md bg-muted px-1 text-13 font-semibold tabular-nums" dir="ltr">
                {item.qty}
              </span>
              <span className="min-w-0 flex-1 break-words font-medium leading-6">{item.item_name}</span>
              <span className="shrink-0 font-semibold leading-6 tabular-nums" dir="ltr">{formatCurrency(item.amount)}</span>
            </li>
          ))}
        </ul>
        {totals && (
          <div className="space-y-1.5 border-t border-hair2 bg-rail px-panelX py-panelY">
            {showSubtotal && (
              <Row label={t('payment.subtotal')} testId="payment-subtotal">
                {formatCurrency(taxesAddUp && lines ? lines.subtotal : totals.subtotal)}
              </Row>
            )}
            {taxesAddUp &&
              added.map((tax) => (
                <Row key={tax.description} label={tax.description} testId="payment-tax-added">
                  {formatCurrency(tax.amount)}
                </Row>
              ))}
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
            {showBillTotal && <Row label={t('payment.bill_total')}>{formatCurrency(billTotal)}</Row>}
            {showBillTotal && includedTaxes}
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
            {prepaid?.state !== 'over' && (
              <Row label={t('payment.total_to_pay')} strong testId="payment-to-pay" className={showSubtotal || showBillTotal ? 'border-t border-hair2 pt-2' : undefined}>
                {formatCurrency(payment.due)}
              </Row>
            )}
            {!showBillTotal && includedTaxes}
          </div>
        )}
      </div>
    </section>
  );
};

export default BillPane;
