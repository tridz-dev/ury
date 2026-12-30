export type ServiceModeCode = 'TABLE' | 'COUNTER' | 'PICKUP' | 'DELIVERY';

export const MODE_LABELS: Record<ServiceModeCode, string> = {
  TABLE: 'At a table',
  COUNTER: 'Counter',
  PICKUP: 'Pickup',
  DELIVERY: 'Delivery',
};

const MODE_STYLES: Record<ServiceModeCode, string> = {
  TABLE: 'bg-blue-100 text-blue-800',
  COUNTER: 'bg-amber-100 text-amber-800',
  PICKUP: 'bg-green-100 text-green-800',
  DELIVERY: 'bg-purple-100 text-purple-800',
};

interface ModeBadgeProps {
  mode?: string | null;
  changed?: boolean;
}

/** Service-mode pill for POS/Captain order headers; `changed` adds the CHANGED marker. */
const ModeBadge = ({ mode, changed = false }: ModeBadgeProps) => {
  const code = (mode || '').toUpperCase() as ServiceModeCode;
  if (!(code in MODE_LABELS)) return null;
  return (
    <span
      data-testid="mode-badge"
      data-mode={code}
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${MODE_STYLES[code]}`}
    >
      {MODE_LABELS[code]}
      {changed && <span className="font-bold">CHANGED</span>}
    </span>
  );
};

export default ModeBadge;
