import type { ReactNode } from 'react';
import { Check, Gift, Loader2 } from 'lucide-react';
import { formatCurrency } from '@ury/core';
import { Button, cn } from '@ury/ui';
import { t } from '../../i18n';
import type { LoyaltyCapabilities, LoyaltyMember } from '../../lib/pos-loyalty-api';
import { tierLabel } from '../../lib/pos-loyalty-api';
import type { MemberCheck } from '../../lib/member-check';

interface LoyaltyCardProps {
  label: string;
  capabilities: LoyaltyCapabilities;
  check: MemberCheck;
  /** The member the cashier chose in the sheet: it wins over the one found by the phone of the bill. */
  member: LoyaltyMember | null;
  /** The customer the sale is for: only this one earns. */
  customer: string;
  phone: string | null;
  applied: { points: number; amount: number } | null;
  disabled: boolean;
  onOpen: (mode: 'find' | 'member' | 'enrol') => void;
  onRetry: () => void;
  /** Puts the member's customer on the bill, so that the sale earns for them. */
  onAdd: (customer: string, name: string) => void;
}

const TONES = {
  quiet: { box: 'border-border bg-card', chip: 'bg-primary-tint text-primary' },
  member: { box: 'border-primary-tint-border bg-primary-tint', chip: 'bg-primary text-primary-foreground' },
  applied: { box: 'border-success-tint-border bg-success-tint', chip: 'bg-success text-success-foreground' },
};

/** Loyalty on the payment page: one block with one main action, the same height in every state. It never holds up Pay. */
const LoyaltyCard = ({
  label, capabilities, check, member: chosen, customer, phone, applied, disabled, onOpen, onRetry, onAdd,
}: LoyaltyCardProps) => {
  const member = chosen ?? (check.state === 'member' ? check.member : null);
  const tier = member && capabilities.tiers ? tierLabel(member) : '';
  const name = member?.name || member?.member_id || '';
  // The phone led to another customer record than the one of the bill. That can be another person, so the cashier decides.
  const other = member?.customer && member.customer !== customer ? member.customer : null;
  const onBill = Boolean(member?.customer) && !other;

  const action = (text: string, onClick: () => void, extra?: { quiet?: boolean; testId?: string; name?: string }) => (
    <Button
      variant={extra?.quiet ? 'ghost' : 'outline'}
      size="touch"
      className={cn(
        'shrink-0 px-3 font-semibold text-primary hover:text-primary',
        !extra?.quiet && 'border-primary bg-card hover:border-primary hover:bg-primary-tint'
      )}
      onClick={onClick}
      disabled={disabled}
      aria-label={extra?.name}
      data-testid={extra?.testId}
    >
      {text}
    </Button>
  );

  let tone: keyof typeof TONES = 'quiet';
  let title: ReactNode = label;
  let text: ReactNode;
  let actions: ReactNode;
  if (applied) {
    tone = 'applied';
    title = t('loyalty.points_used', { n: applied.points });
    text = [name, tier].filter(Boolean).join(' · ') || label;
    actions = (
      <>
        <span dir="ltr" className="shrink-0 text-lg font-bold tabular-nums text-success-700">
          -{formatCurrency(applied.amount)}
        </span>
        {action(t('common.remove'), () => onOpen('member'), { quiet: true, testId: 'loyalty-open', name: `${t('common.remove')}: ${label}` })}
      </>
    );
  } else if (member) {
    tone = other ? 'quiet' : 'member';
    title = (
      <>
        <span className="truncate">{name}</span>
        {tier && (
          <span className="shrink-0 rounded-full border border-warning-tint-border bg-warning-tint px-2 py-0.5 text-xs font-semibold text-warning-700">
            {tier}
          </span>
        )}
      </>
    );
    if (other) {
      text = t('loyalty.member_other_customer');
      actions = action(t('loyalty.add_to_bill'), () => onAdd(other, name), { testId: 'loyalty-add' });
    } else if (member.has_points) {
      text = t(onBill ? 'loyalty.member_on_bill_points' : 'loyalty.member_has_points');
      actions = action(t('loyalty.use_points'), () => onOpen('member'), { testId: 'loyalty-open' });
    } else {
      text = t(onBill ? 'loyalty.member_earns' : 'loyalty.no_points');
      actions = action(t('loyalty.details'), () => onOpen('member'), { quiet: true, testId: 'loyalty-open' });
    }
  } else if (check.state === 'checking') {
    text = t('loyalty.checking');
    actions = action(t('loyalty.find_member'), () => onOpen('find'), { quiet: true, testId: 'loyalty-open' });
  } else if (check.state === 'unavailable') {
    text = t('loyalty.not_answering');
    // Trying again counts against the same allowance of automatic checks, so Find stays next to it.
    actions = (
      <>
        {action(t('common.try_again'), onRetry, { quiet: true, name: `${t('common.try_again')}: ${label}` })}
        {action(t('loyalty.find_member'), () => onOpen('find'), { testId: 'loyalty-open' })}
      </>
    );
  } else if (check.state === 'shared') {
    text = t('loyalty.error_phone_shared');
    actions = action(t('loyalty.find_member'), () => onOpen('find'), { testId: 'loyalty-open' });
  } else if (check.state === 'not_member') {
    title = t('loyalty.not_member');
    text = <span dir="ltr">{phone}</span>;
    actions = (
      <>
        {action(t('loyalty.other_number'), () => onOpen('find'), { quiet: true, testId: 'loyalty-open' })}
        {capabilities.enrol && action(t('loyalty.join'), () => onOpen('enrol'), { testId: 'loyalty-join' })}
      </>
    );
  } else {
    text = t('loyalty.ask_member');
    actions = action(t('loyalty.find_member'), () => onOpen('find'), { testId: 'loyalty-open' });
  }

  return (
    <section
      aria-label={label}
      className={cn('flex min-h-16 items-center gap-3 rounded-lg border px-3 py-2 shadow-sm', TONES[tone].box)}
      data-testid={applied ? 'payment-loyalty-row' : 'loyalty-card'}
      data-state={applied ? 'applied' : other ? 'not_on_bill' : member ? 'member' : check.state}
    >
      <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', TONES[tone].chip)} aria-hidden="true">
        {check.state === 'checking' && !member && !applied ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : applied ? (
          <Check className="h-5 w-5" />
        ) : (
          <Gift className="h-5 w-5" />
        )}
      </span>
      <div className="min-w-0 flex-1" role="status">
        <p className="flex min-w-0 items-center gap-2 text-base font-semibold leading-tight">{title}</p>
        <p className="mt-0.5 text-sm leading-tight text-muted-foreground">{text}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">{actions}</div>
    </section>
  );
};

export default LoyaltyCard;
