import { Gift } from 'lucide-react';
import { cn } from '@ury/ui';
import { t } from '../i18n';
import { loyaltyConfig, tierLabel, type LoyaltyMember } from '../lib/pos-loyalty-api';

/** Small sign that a customer is a loyalty member: the tier where there is one, else "Member". Never the balance. */
const MemberMark = ({ member, className }: { member: LoyaltyMember; className?: string }) => {
  const tier = loyaltyConfig()?.capabilities.tiers ? tierLabel(member) : '';
  return (
    <span
      className={cn(
        'inline-flex h-6 min-w-0 shrink-0 items-center gap-1 rounded-full border border-primary-tint-border bg-primary-tint px-2 text-xs font-semibold text-primary',
        className
      )}
      data-testid="member-mark"
    >
      <Gift className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {tier && <span className="sr-only">{t('loyalty.member')}</span>}
      <span className="max-w-24 truncate">{tier || t('loyalty.member')}</span>
    </span>
  );
};

export default MemberMark;
