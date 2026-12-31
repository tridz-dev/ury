import * as React from 'react';
import { cn } from '../lib/cn';
import { accentBarClass, surfaceClass } from '../lib/surface';

export interface NavPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  /** The small heading of the list. */
  title: string;
  titleClassName?: string;
}

/** A contained list of places to go to: categories of a menu, states of an order. */
export const NavPanel = React.forwardRef<HTMLDivElement, NavPanelProps>(
  ({ title, titleClassName, className, children, ...props }, ref) => (
    <div ref={ref} className={cn(surfaceClass, 'flex min-h-0 flex-col overflow-hidden', className)} {...props}>
      <h2 aria-hidden className={cn('flex-shrink-0 truncate px-3 pb-2 pt-3 text-xs font-semibold uppercase tracking-wide text-text-tertiary', titleClassName)}>
        {title}
      </h2>
      {children}
    </div>
  ),
);
NavPanel.displayName = 'NavPanel';

export interface NavPanelItemProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: React.ReactNode;
  label: string;
  /** How many there are behind it. Left out where that is not known; zero is a number. */
  count?: number;
  active: boolean;
}

export const NavPanelItem = React.forwardRef<HTMLButtonElement, NavPanelItemProps>(
  ({ icon, label, count, active, className, ...props }, ref) => {
    const countId = React.useId();
    return (
    <button
      ref={ref}
      type="button"
      aria-pressed={active}
      // The name stays the label; how many there are is said after it.
      aria-describedby={count === undefined ? undefined : countId}
      className={cn(
        'flex min-h-11 w-full select-none touch-manipulation items-center gap-1.5 rounded-md px-2 py-1.5 text-start text-13 leading-tight transition-colors lg:gap-2 lg:text-sm',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
        '[&_svg]:pointer-events-none [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0',
        active ? cn(accentBarClass, 'bg-primary-tint font-semibold text-primary') : 'font-medium text-muted-foreground hover:bg-muted hover:text-foreground',
        className,
      )}
      {...props}
    >
      {icon}
      <span data-label className="min-w-0 flex-1 break-words">
        {label}
      </span>
      {count !== undefined && (
        <span id={countId} data-count aria-hidden className={cn('flex-shrink-0 text-xs font-normal tabular-nums', active ? 'text-primary' : 'text-muted-foreground')}>
          {count}
        </span>
      )}
    </button>
    );
  },
);
NavPanelItem.displayName = 'NavPanelItem';
