import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@ury/ui';

/** The head of a group on a page: what it is, with its icon, and at the end what can be done with all of it. */
const SectionTitle = ({ icon: Icon, children, action, className }: {
  icon: LucideIcon;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) => (
  <div className={cn('flex min-h-8 items-center gap-2', className)}>
    <Icon className="h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden />
    <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{children}</h2>
    {/* A full-height control beside a heading must not make the heading taller. */}
    {action && <div className="-my-1.5 flex flex-shrink-0 items-center">{action}</div>}
  </div>
);

export default SectionTitle;
