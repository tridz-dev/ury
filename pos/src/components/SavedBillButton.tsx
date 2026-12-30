import { useNavigate } from 'react-router-dom';
import { Button } from '@ury/ui';
import { t } from '../i18n';
import { paymentPath, type PaymentRouteState } from '../lib/payment-route';

/** The way to the bill of the order just saved without paying. Part of the page, so it covers nothing. */
export default function SavedBillButton({ bill, className }: { bill: string; className?: string }) {
  const navigate = useNavigate();
  return (
    <Button
      variant="outline"
      size="touch"
      className={className}
      onClick={() => navigate(paymentPath(bill), { state: { from: '/register' } satisfies PaymentRouteState })}
    >
      <span role="status">{t('cart.order_saved')}</span>
      <span className="text-primary">{t('cart.pay_now')}</span>
    </Button>
  );
}
