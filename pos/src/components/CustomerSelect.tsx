import { useEffect, useRef, useState } from 'react';
import { User } from 'lucide-react';
import { Button } from '@ury/ui';
import { usePOSStore } from '../store/pos-store';
import { t } from '../i18n';
import { AggregatorSelect } from './AggregatorSelect';
import { CustomerPicker } from './CustomerPicker';
import MemberMark from './MemberMark';
import { useMemberCheck } from '../lib/member-check';

interface CustomerSelectProps {
  disabled?: boolean;
}

export function CustomerSelect({ disabled }: CustomerSelectProps) {
  const { selectedCustomer, setSelectedCustomer, selectedOrderType, posProfile } = usePOSStore();
  const picker = useRef<HTMLDivElement>(null);
  const [changing, setChanging] = useState(false);
  // Not for the customer used when nobody is named: that one has no phone of a guest.
  const named = selectedOrderType !== 'Aggregators' && selectedCustomer?.id !== posProfile?.default_customer?.customer;
  const loyalty = useMemberCheck(named ? selectedCustomer?.phone : null);
  // The phone can lead to another customer record: this sale would not earn for that member.
  const member =
    loyalty.state === 'member' && (!loyalty.member.customer || loyalty.member.customer === selectedCustomer?.id)
      ? loyalty.member
      : null;

  // Change is pressed to search for somebody else, so the search is ready to type in.
  useEffect(() => {
    if (!changing || selectedCustomer) return;
    picker.current?.querySelector('input')?.focus();
    setChanging(false);
  }, [changing, selectedCustomer]);

  if (selectedOrderType === 'Aggregators') {
    return (
      <div className="pb-2">
        <AggregatorSelect />
      </div>
    );
  }

  if (selectedCustomer) {
    return (
      <div className="flex min-h-11 items-center gap-3 text-sm">
        <span aria-hidden className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <User className="h-4 w-4" />
        </span>
        {/* On two lines, so that the member mark does not cut the phone number. */}
        <p className="min-w-0 flex-1 leading-tight">
          <span className="block truncate font-medium text-foreground">{selectedCustomer.name}</span>
          {selectedCustomer.phone && (
            <span className="block truncate text-muted-foreground">
              <bdi dir="ltr">{selectedCustomer.phone}</bdi>
            </span>
          )}
        </p>
        {member && <MemberMark member={member} />}
        <Button
          variant="ghost"
          size="touch"
          className="-me-3 px-3 text-primary"
          disabled={disabled}
          onClick={() => {
            setChanging(true);
            setSelectedCustomer(null);
          }}
        >
          {t('common.change')}
        </Button>
      </div>
    );
  }

  return (
    <div ref={picker} className="pb-2">
      <CustomerPicker
        value={selectedCustomer}
        onChange={setSelectedCustomer}
        // The customer stays editable on an open (draft) order so staff can replace a walk-in
        // or provisional customer before payment. Order type stays locked while updating.
        disabled={disabled}
      />
    </div>
  );
}
