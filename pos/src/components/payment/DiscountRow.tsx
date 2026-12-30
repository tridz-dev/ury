import { useState } from 'react';
import { formatCurrency } from '@ury/core';
import { Button, Input, SegmentedControl } from '@ury/ui';
import { t } from '../../i18n';
import type { DiscountType } from '../../lib/payment-api';
import SideSheet from '../common/SideSheet';
import type { Payment } from './usePayment';

const QUICK = [5, 10, 15, 20];

/** One line on the page; the choices open in a side sheet so the payment methods never move. */
const DiscountRow = ({ payment }: { payment: Payment }) => {
  const { discount, totals, maxDiscountPercentage: max, panelOwnsDiscount } = payment;
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<DiscountType>('percentage');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const applied = discount.value !== null;
  const locked = payment.working !== null;

  const show = () => {
    setType(discount.type);
    setValue(applied ? String(discount.value) : '');
    setError(null);
    setOpen(true);
  };

  const apply = (kind: DiscountType, raw: string) => {
    const amount = parseFloat(raw);
    const subtotal = totals?.subtotal || Infinity;
    if (!(amount > 0)) return setError(t('errors.invalid_discount'));
    if (kind === 'percentage' && amount > 100) return setError(t('errors.discount_exceeds_max'));
    if (kind === 'amount' && amount > subtotal) return setError(t('errors.discount_amount_exceeds_total'));
    const percentage = kind === 'percentage' ? amount : (amount * 100) / subtotal;
    if (max && percentage > max + 0.005) return setError(t('errors.discount_above_limit', { limit: `${max}%` }));
    payment.applyDiscount({ type: kind, value: amount });
    setOpen(false);
  };

  return (
    <div className="flex min-h-12 items-center justify-between gap-3 border-t border-border" data-testid="payment-discount-row">
      <span className="text-sm font-medium">{t('payment.discount')}</span>
      {panelOwnsDiscount ? (
        <span className="text-sm text-muted-foreground">
          {payment.loyaltyDiscount ? t('payment.discount_by_loyalty') : <span dir="ltr">-{formatCurrency(payment.panelDiscount)}</span>}
        </span>
      ) : (
        <div className="flex items-center gap-1">
          {applied ? (
            <>
              <Button variant="ghost" className="h-11 tabular-nums" onClick={show} disabled={locked}>
                <span dir="ltr">
                  {discount.type === 'percentage' ? `${discount.value}%` : `-${formatCurrency(discount.value ?? 0)}`}
                </span>
              </Button>
              <Button
                variant="ghost"
                className="h-11"
                onClick={() => payment.applyDiscount({ type: discount.type, value: null })}
                disabled={locked}
                aria-label={`${t('common.remove')}: ${t('payment.discount')}`}
              >
                {t('common.remove')}
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              className="h-11"
              onClick={show}
              disabled={locked || !totals}
              aria-label={`${t('common.add')}: ${t('payment.discount')}`}
            >
              {t('common.add')}
            </Button>
          )}
        </div>
      )}

      <SideSheet
        open={open}
        onClose={() => setOpen(false)}
        title={t('payment.discount')}
        description={max > 0 ? t('payment.discount_up_to', { limit: `${max}%` }) : undefined}
        footer={
          <Button type="submit" form="discount-form" size="lg">
            {t('common.apply')}
          </Button>
        }
      >
        <form
          id="discount-form"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            apply(type, value);
          }}
        >
          <SegmentedControl<DiscountType>
            aria-label={t('payment.discount')}
            className="w-full [&_button]:h-11 [&_button]:flex-1"
            value={type}
            options={[
              { value: 'percentage', label: t('payment.discount_percent') },
              { value: 'amount', label: t('payment.discount_type_amount') },
            ]}
            onChange={(next) => {
              setType(next);
              setValue('');
              setError(null);
            }}
          />
          {type === 'percentage' && (
            <div className="grid grid-cols-4 gap-2">
              {QUICK.filter((n) => !max || n <= max).map((n) => (
                <Button key={n} type="button" variant="outline" className="h-11" onClick={() => setValue(String(n))}>
                  {n}%
                </Button>
              ))}
            </div>
          )}
          <Input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            size="lg"
            dir="ltr"
            variant={error ? 'error' : 'default'}
            aria-label={type === 'amount' ? t('payment.discount_amount_placeholder') : t('payment.discount_placeholder')}
            placeholder={type === 'amount' ? t('payment.discount_amount_placeholder') : t('payment.discount_placeholder')}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
          />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </form>
      </SideSheet>
    </div>
  );
};

export default DiscountRow;
