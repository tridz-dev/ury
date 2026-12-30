import type { ReactNode } from 'react';
import { Button } from '@ury/ui';

/** One 48px line under the payment methods: what it is at the start, what to do about it at the end. */
const ExtraRow = ({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) => (
  <div className="flex min-h-12 items-center justify-between gap-2 border-t border-border" data-testid={testId}>
    <span className="text-sm font-medium">{label}</span>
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
    className="-me-3 h-11 min-w-0 px-3 text-sm"
    onClick={onClick}
    disabled={disabled}
    aria-label={label}
    data-testid={testId}
  >
    <span className="truncate">{children}</span>
  </Button>
);

export default ExtraRow;
