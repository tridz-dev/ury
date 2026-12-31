import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button, cn, Dialog, DialogContent, DialogDescription, DialogTitle } from '@ury/ui';
import { t } from '../../i18n';

export interface SideSheetProps {
  open: boolean;
  /** Called by the close button, Escape and a tap outside. */
  onClose: () => void;
  /** Translated heading; also names the dialog for screen readers. */
  title: string;
  description?: string;
  /** Stands before the title on the brand tint. */
  icon?: ReactNode;
  children: ReactNode;
  /** Stays at the bottom while the body scrolls. Put the one primary button here. */
  footer?: ReactNode;
  className?: string;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A panel on the end side (right, or left in right-to-left): full width under
 * 1024px, narrow above. Built on the shared Dialog, which gives the focus trap,
 * Escape, scroll lock and focus return. Do not use `autoFocus` inside it: that
 * moves focus before the Dialog records where to return it.
 */
export default function SideSheet({
  open,
  onClose,
  title,
  description,
  icon,
  children,
  footer,
  className,
}: SideSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  // The Dialog only wraps Tab at the first and last control. After a tap on
  // plain text, or when the focused control is removed, focus sits on the panel
  // or the body and Tab could walk out into the page behind.
  useEffect(() => {
    if (!open) return;
    const keepInside = (event: KeyboardEvent) => {
      const active = document.activeElement;
      if (event.key !== 'Tab' || (active !== document.body && active !== panelRef.current)) return;
      const controls = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!controls?.length) return;
      event.preventDefault();
      controls[event.shiftKey ? controls.length - 1 : 0].focus();
    };
    document.addEventListener('keydown', keepInside);
    return () => document.removeEventListener('keydown', keepInside);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()} className="items-stretch justify-end">
      <DialogContent
        ref={panelRef}
        tabIndex={-1}
        showCloseButton={false}
        className={cn(
          'mx-0 flex h-full max-h-none w-full max-w-none flex-col rounded-none border-s border-border lg:max-w-md',
          className,
        )}
      >
        <div className="flex flex-shrink-0 items-center gap-grid-gap border-b border-border px-panelX py-panelY">
          {icon && (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-tint text-primary" aria-hidden="true">
              {icon}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close')}>
            <X className="h-5 w-5" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-panelX py-panelY">{children}</div>
        {footer && (
          <div className="flex flex-shrink-0 flex-col gap-2 border-t border-border px-panelX py-panelY">
            {footer}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
