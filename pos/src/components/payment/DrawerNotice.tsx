import { Banknote } from 'lucide-react';
import { t } from '../../i18n';
import { usePOSStore } from '../../store/pos-store';
import { shiftName, useTill } from '../till-context';
import type { Bill } from './bill';

/** Whose drawer the cash of this bill belongs in, when a manager takes it on the shift of someone else. */
const DrawerNotice = ({ bill }: { bill: Bill }) => {
  const { sharedShifts } = useTill();
  const { posProfile } = usePOSStore();
  if (sharedShifts.length === 0) return null;

  // With several cashiers every bill has its own; one without belongs to the main cashier.
  const cashier = posProfile?.multiple_cashier === 1 ? bill.cashier || posProfile.owner : sharedShifts[0].user;
  const shift = sharedShifts.find((open) => open.user === cashier);
  return (
    <div className="mb-3 flex min-h-12 items-center gap-2 rounded-md bg-muted px-3 text-sm font-medium" data-testid="cash-drawer">
      <Banknote className="h-5 w-5 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1">{t('shift.cash_drawer', { name: shift ? shiftName(shift) : cashier })}</p>
    </div>
  );
};

export default DrawerNotice;
