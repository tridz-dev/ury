import React, { Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatCurrency } from '@ury/core';
import { t } from '../../i18n';
import LoyaltyRedeemPanel from '../LoyaltyRedeemPanel';
import SideSheet from '../common/SideSheet';
import ExtraRow, { RowAction } from './ExtraRow';
import type { Payment } from './usePayment';

// Loaded only when an installed app has registered a payment panel, so other sites do not download it.
const PaymentPanelSlot = React.lazy(() => import('../PaymentPanelSlot'));

/** Loyalty as one line that opens a side sheet, and the panels of other apps below it. */
const LoyaltySection = ({ payment, invoice }: { payment: Payment; invoice: string }) => {
  const { loyalty, panels, totals, setLoyaltyActive } = payment;
  const disabled = payment.working !== null;
  const pointsPaid = totals?.loyalty ?? 0;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [halfDone, setHalfDone] = useState(false);
  const [member, setMember] = useState<string | null>(null);
  // The panel lives in this element, which the sheet shows while it is open. It stays mounted when the sheet closes:
  // it holds the member, and restores points already on the bill when the page opens.
  const [host] = useState(() => document.createElement('div'));

  // A closed sheet never holds up Pay.
  useEffect(() => setLoyaltyActive(open && halfDone), [open, halfDone, setLoyaltyActive]);

  return (
    <>
      {loyalty && (
        <>
          <ExtraRow
            label={payment.loyaltyLabel}
            testId={pointsPaid > 0 ? 'payment-loyalty-row' : undefined}
          >
            <RowAction
              testId="loyalty-open"
              onClick={() => setOpen(true)}
              disabled={disabled || !totals}
              label={pointsPaid > 0 || member ? undefined : `${t('common.add')}: ${payment.loyaltyLabel}`}
            >
              {pointsPaid > 0
                ? t('payment.points_used_row', { points: totals?.loyalty_points ?? 0, amount: formatCurrency(pointsPaid) })
                : (member ?? t('common.add'))}
            </RowAction>
          </ExtraRow>
          {/* Not while a request runs: it changes the bill that would be paid. */}
          <SideSheet open={open} onClose={() => !busy && setOpen(false)} title={t('loyalty.title')}>
            <div ref={(el) => void el?.append(host)} />
          </SideSheet>
          {createPortal(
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
              sheet={{ open, onDone: () => setOpen(false), onBusy: setBusy, onMember: setMember }}
              onCustomer={payment.setCustomer}
              onDiscount={payment.handleLoyaltyDiscount}
              onTender={payment.handleLoyaltyTender}
              onPayload={(payload) => payment.handlePanelPayload('pos_loyalty', payload)}
              onActiveChange={setHalfDone}
              onCancel={payment.resetCustomer}
            />,
            host
          )}
        </>
      )}
      {panels.length > 0 && (
        <div className="border-t border-border pt-3">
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
        </div>
      )}
    </>
  );
};

export default LoyaltySection;
