import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Gift } from 'lucide-react';
import { t } from '../../i18n';
import { rememberMember, usablePhone, useMemberCheck } from '../../lib/member-check';
import { loyaltyMissing, posLoyaltyApi, type LoyaltyMember } from '../../lib/pos-loyalty-api';
import { usePOSStore } from '../../store/pos-store';
import LoyaltyRedeemPanel, { type LoyaltyApplication, type LoyaltyStart } from '../LoyaltyRedeemPanel';
import SideSheet from '../common/SideSheet';
import { Button } from '@ury/ui';
import type { Bill } from './bill';
import LoyaltyCard from './LoyaltyCard';
import type { Payment } from './usePayment';

/** ERPNext points saved on the bill where this till's panel does not handle them (loyalty off, or another system chosen
 * since): they can still be taken off. */
const PointsOnBill = ({ payment, invoice }: { payment: Payment; invoice: string }) => {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await posLoyaltyApi.remove(invoice);
      await payment.handleLoyaltyTender();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>{t('loyalty.points_used', { n: payment.totals?.loyalty_points ?? 0 })}</span>
      <Button
        variant="outline"
        onClick={() => void remove()}
        disabled={busy || payment.working !== null}
        data-testid="points-on-bill-remove"
      >
        {t('loyalty.remove')}
      </Button>
      {failed && <p className="w-full text-destructive">{failed}</p>}
    </div>
  );
};

/** Loyalty as a block of its own that opens a side sheet. It says by itself whether the guest is a member. */
const LoyaltySection = ({ payment, bill }: { payment: Payment; bill: Bill }) => {
  const { loyalty, totals, setLoyaltyActive } = payment;
  const { posProfile } = usePOSStore();
  const disabled = payment.working !== null;
  const pointsPaid = totals?.loyalty ?? 0;
  const [start, setStart] = useState<LoyaltyStart | null>(null);
  const [busy, setBusy] = useState(false);
  const [halfDone, setHalfDone] = useState(false);
  const [member, setMember] = useState<LoyaltyMember | null>(null);
  const [applied, setApplied] = useState<LoyaltyApplication | null>(null);
  /** The phone the loyalty system has for a member on this bill; undefined until it has answered. */
  const [memberPhone, setMemberPhone] = useState<string | null | undefined>(undefined);
  // The panel lives in this element, which the sheet shows while it is open. It stays mounted when the sheet closes:
  // it holds the member, and restores points already on the bill when the page opens.
  const [host] = useState(() => document.createElement('div'));
  const open = start !== null;

  // Neither the customer used when nobody is named nor a delivery app's bill has the phone of a guest to check.
  const delivery = bill.order_type === 'Aggregators';
  const named = !delivery && bill.customer !== posProfile?.default_customer?.customer;
  // A customer chosen on this page takes the place of the bill's, with their phone.
  const chosen = payment.picked;
  const billPhone = chosen ? usablePhone(chosen.phone) : named ? usablePhone(bill.mobile_number) : null;
  const waiting = memberPhone === undefined;
  const phone = waiting || delivery ? null : chosen ? billPhone : (memberPhone ?? billPhone);
  const used = pointsPaid > 0 || applied !== null;
  const { again, ...asked } = useMemberCheck(used || member ? null : phone);
  const check = waiting && billPhone ? { state: 'checking' as const } : asked;

  // A closed sheet never holds up Pay.
  useEffect(() => setLoyaltyActive(open && halfDone), [open, halfDone, setLoyaltyActive]);

  const onMember = useCallback((found: LoyaltyMember | null, number: string) => {
    setMember(found);
    const key = usablePhone(number);
    if (found && key) rememberMember(key, found);
  }, []);

  const onBill =
    pointsPaid > 0 && (!loyalty || loyalty.capabilities.redeem_mode === 'discount') ? (
      <PointsOnBill payment={payment} invoice={bill.name} />
    ) : null;
  if (!loyalty) {
    const missing = loyaltyMissing();
    return (
      <>
        {onBill}
        {missing && <p className="text-sm text-muted-foreground" data-testid="loyalty-missing">{missing}</p>}
      </>
    );
  }
  return (
    <>
      {onBill}
      <LoyaltyCard
        label={payment.loyaltyLabel}
        capabilities={loyalty.capabilities}
        check={check}
        member={member}
        customer={payment.customer}
        phone={phone}
        applied={pointsPaid > 0 ? { points: totals?.loyalty_points ?? 0, amount: pointsPaid } : applied}
        disabled={disabled || !totals}
        onOpen={(mode) =>
          setStart({
            mode,
            phone: phone ?? '',
            name: chosen?.name ?? (named ? bill.customer_name || '' : ''),
            member: member ?? (check.state === 'member' ? check.member : null),
          })
        }
        onRetry={again}
        onAdd={payment.setCustomer}
      />
      {/* Not while a request runs: it changes the bill that would be paid. */}
      <SideSheet
        open={open}
        onClose={() => !busy && setStart(null)}
        title={t('loyalty.title')}
        icon={<Gift className="h-5 w-5" />}
      >
        <div ref={(el) => void el?.append(host)} />
      </SideSheet>
      {createPortal(
        <LoyaltyRedeemPanel
          invoice={bill.name}
          customer={payment.customer}
          currency={payment.currency}
          billTotal={
            loyalty.capabilities.redeem_mode === 'tender'
              ? (totals?.bill_total ?? (totals?.payable ?? 0) + pointsPaid)
              : (totals?.subtotal ?? 0)
          }
          disabled={disabled}
          capabilities={loyalty.capabilities}
          sheet={{ start, onDone: () => setStart(null), onBusy: setBusy, onMember, onApplied: setApplied, onStatus: setMemberPhone }}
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
  );
};

export default LoyaltySection;
