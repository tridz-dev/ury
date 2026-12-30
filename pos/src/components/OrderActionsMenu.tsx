import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from 'react';
import { GitMerge, MinusCircle, MoreVertical, Pencil, Printer, SplitSquareHorizontal, XCircle, type LucideIcon } from 'lucide-react';
import { Button, cn } from '@ury/ui';
import { t } from '../i18n';

interface OrderActionsMenuProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  showEdit?: boolean;
  editDisabled?: boolean;
  onEdit?: () => void;
  showSplitBill?: boolean;
  onSplitBill?: () => void;
  showMergeBill?: boolean;
  onMergeBill?: () => void;
  showReprintKOT?: boolean;
  onReprintKOT?: () => void;
  showRemoveSent?: boolean;
  onRemoveSent?: () => void;
  showCancel?: boolean;
  onCancel?: () => void;
  /** Already translated. When set, split, merge and cancel are disabled and this says why. */
  blockedReason?: string;
}

interface Action {
  show: boolean;
  icon: LucideIcon;
  label: string;
  run?: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

const OrderActionsMenu = ({
  isOpen,
  onOpenChange,
  showEdit = false,
  editDisabled = false,
  onEdit,
  showSplitBill = false,
  onSplitBill,
  showMergeBill = false,
  onMergeBill,
  showReprintKOT = false,
  onReprintKOT,
  showRemoveSent = false,
  onRemoveSent,
  showCancel = false,
  onCancel,
  blockedReason,
}: OrderActionsMenuProps) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: globalThis.MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onOpenChange(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, onOpenChange]);

  const blocked = Boolean(blockedReason);
  const actions: Action[] = [
    { show: showEdit, icon: Pencil, label: t('orders.edit_order'), run: onEdit, disabled: editDisabled },
    { show: showSplitBill, icon: SplitSquareHorizontal, label: t('bill_split.split_bill'), run: onSplitBill, disabled: blocked },
    { show: showMergeBill, icon: GitMerge, label: t('bill_merge.merge_bill'), run: onMergeBill, disabled: blocked },
    { show: showReprintKOT, icon: Printer, label: t('cart.reprint_kot'), run: onReprintKOT },
    { show: showRemoveSent, icon: MinusCircle, label: t('orders.remove_sent'), run: onRemoveSent },
    { show: showCancel, icon: XCircle, label: t('orders.cancel_order'), run: onCancel, disabled: blocked, destructive: true },
  ].filter((action) => action.show);

  if (actions.length === 0) {
    return null;
  }

  const handleToggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onOpenChange(!isOpen);
  };

  return (
    <div className="relative shrink-0" ref={menuRef}>
      <Button
        variant="outline"
        size="icon"
        onClick={handleToggle}
        aria-label={t('order.order_actions')}
        aria-expanded={isOpen}
      >
        <MoreVertical className="h-5 w-5" />
      </Button>

      {isOpen && (
        <div className="absolute end-0 top-full z-50 mt-1 w-64 rounded-lg border border-border bg-popover py-1 shadow-lg">
          {actions.map(({ icon: Icon, label, run, disabled, destructive }) => (
            <Button
              key={label}
              variant="ghost"
              disabled={disabled}
              className={cn('h-12 w-full justify-start gap-2 rounded-none px-4', destructive && 'text-destructive')}
              onClick={(event) => {
                event.stopPropagation();
                onOpenChange(false);
                run?.();
              }}
            >
              <Icon className="h-4 w-4" />
              {label}
            </Button>
          ))}
          {blocked && actions.some((action) => action.disabled) && (
            <p className="border-t border-border px-4 py-2 text-sm text-muted-foreground">{blockedReason}</p>
          )}
        </div>
      )}
    </div>
  );
};

export default OrderActionsMenu;
