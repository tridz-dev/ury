import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ury/ui';
import { t } from '../../i18n';

export interface ClearCartDialogProps {
  /** What the cashier is changing to, already translated; null keeps the dialog closed. */
  to: string | null;
  /** Items the change would clear. */
  count: number;
  onKeep: () => void;
  onConfirm: () => void;
}

/** Asked before a change that empties the cart, because the new menu may differ. */
export default function ClearCartDialog({ to, count, onKeep, onConfirm }: ClearCartDialogProps) {
  if (to === null) return null;
  return (
    <Dialog open onOpenChange={(next) => !next && onKeep()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('order_change.title', { type: to ?? '' })}</DialogTitle>
          <DialogDescription>
            {t(count === 1 ? 'order_change.body_one' : 'order_change.body_other', { count })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" className="h-12 text-sm" onClick={onKeep}>
            {t('order_change.keep')}
          </Button>
          <Button variant="destructive" className="h-12 text-sm" onClick={onConfirm}>
            {t('order_change.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
