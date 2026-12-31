import { getActiveDirection, t } from '../i18n';
import { shiftName, useTill } from './till-context';

/** Tells a manager whose open shift this is. Nothing on an own shift. */
const ShiftLine = () => {
  const { sharedShifts } = useTill();
  if (sharedShifts.length === 0) return null;
  const names = sharedShifts.map(shiftName).join(getActiveDirection() === 'rtl' ? '، ' : ', ');
  return (
    <p role="status" data-testid="shared-shift" className="border-b border-border bg-muted px-4 py-1 text-sm font-medium md:px-6">
      {t(sharedShifts.length === 1 ? 'shift.working_on_one' : 'shift.working_on_several', { name: names })}
    </p>
  );
};

export default ShiftLine;
