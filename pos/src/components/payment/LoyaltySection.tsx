import React, { Suspense } from 'react';
import { formatCurrency } from '@ury/core';
import { t } from '../../i18n';
import LoyaltyRedeemPanel from '../LoyaltyRedeemPanel';
import type { Payment } from './usePayment';

// Loaded only when an installed app has registered a payment panel, so other sites do not download it.
const PaymentPanelSlot = React.lazy(() => import('../PaymentPanelSlot'));

/**
 * Loyalty and the panels of other apps, below the payment methods.
 * WP2: this is the only place to change to move the panel into a SideSheet. Keep the panel mounted while the sheet is
 * closed, because it holds the member and restores points already on the bill when it mounts.
 */
const LoyaltySection = ({ payment, invoice }: { payment: Payment; invoice: string }) => {
  const { loyalty, panels, totals } = payment;
  const disabled = payment.working !== null;
  const pointsPaid = totals?.loyalty ?? 0;
  if (!loyalty && panels.length === 0) return null;

  return (
    <div className="border-t border-border pt-3">
      {panels.length > 0 && (
        <Suspense fallback={null}>
          <PaymentPanelSlot
            panels={panels}
            invoice={invoice}
            customer={payment.customer}
            disabled={disabled}
            onDiscount={payment.handlePanelDiscount}
            onCustomer={payment.setCustomer}
            onPayload={payment.handlePanelPayload}
          />
        </Suspense>
      )}
      {pointsPaid > 0 && (
        <div className="flex min-h-12 items-center justify-between text-sm font-medium" data-testid="payment-loyalty-row">
          <span>{payment.loyaltyLabel}</span>
          <span>
            {t('payment.points_used_row', { points: totals?.loyalty_points ?? 0, amount: formatCurrency(pointsPaid) })}
          </span>
        </div>
      )}
      {loyalty && (
        <LoyaltyRedeemPanel
          invoice={invoice}
          currency={payment.currency}
          billTotal={
            loyalty.capabilities.redeem_mode === 'tender'
              ? (totals?.bill_total ?? (totals?.payable ?? 0) + pointsPaid)
              : (totals?.subtotal ?? 0)
          }
          disabled={disabled}
          capabilities={loyalty.capabilities}
          onCustomer={payment.setCustomer}
          onDiscount={payment.handleLoyaltyDiscount}
          onTender={payment.handleLoyaltyTender}
          onPayload={(payload) => payment.handlePanelPayload('pos_loyalty', payload)}
          onActiveChange={payment.setLoyaltyActive}
          onCancel={payment.resetCustomer}
        />
      )}
    </div>
  );
};

export default LoyaltySection;
