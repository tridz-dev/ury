import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@ury/ui';

/** One 48px line: what it is at the start, what to do about it at the end. */
const ExtraRow = ({ label, icon: Icon, children, testId }: { label: string; icon?: LucideIcon; children: ReactNode; testId?: string }) => (
  <div className="flex min-h-12 items-center justify-between gap-2" data-testid={testId}>
    <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
      {Icon && <Icon className="h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden />}
      {label}
    </span>
    <div className="flex min-w-0 items-center gap-2">{children}</div>
  </div>
);

interface RowActionProps {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** For screen readers, where the text alone does not say which line it belongs to. */
  label?: string;
  testId?: string;
}

/** Its text ends on the same edge as the amounts. */
export const RowAction = ({ children, onClick, disabled, label, testId }: RowActionProps) => (
  <Button
    variant="ghost"
    size="touch"
    className="-me-4 min-w-0 font-semibold text-primary hover:text-primary"
    onClick={onClick}
    disabled={disabled}
    aria-label={label}
    data-testid={testId}
  >
    <span className="truncate">{children}</span>
  </Button>
);

export default ExtraRow;
