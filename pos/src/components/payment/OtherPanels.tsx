import React, { Suspense } from 'react';
import type { Payment } from './usePayment';

// Loaded only when an installed app has registered a payment panel, so other sites do not download it.
const PaymentPanelSlot = React.lazy(() => import('../PaymentPanelSlot'));

/** The payment panels of other apps. */
const OtherPanels = ({ payment, invoice }: { payment: Payment; invoice: string }) =>
  payment.panels.length > 0 && (
    <div className="border-t border-border pt-3">
      <Suspense fallback={null}>
        <PaymentPanelSlot
          panels={payment.panels}
          invoice={invoice}
          customer={payment.customer}
          disabled={payment.working !== null}
          onDiscount={payment.handlePanelDiscount}
          onCustomer={payment.setCustomer}
          onPayload={payment.handlePanelPayload}
        />
      </Suspense>
    </div>
  );

export default OtherPanels;
