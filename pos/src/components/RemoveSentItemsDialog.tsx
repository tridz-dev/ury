import { useEffect, useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Spinner } from '@ury/ui';
import { Trash2 } from 'lucide-react';
import DangerButton from './common/DangerButton';
import { t } from '../i18n';

export interface SentItem {
  name: string;
  item_name: string;
  qty: number;
}

interface Props<T extends SentItem> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: T[];
  /** Takes one off the line. Reports its own success or failure. */
  onRemove: (item: T) => Promise<void>;
}

/** Taking a dish off a bill the kitchen already has: choose it, then confirm it by name. */
export default function RemoveSentItemsDialog<T extends SentItem>({ open, onOpenChange, items, onRemove }: Props<T>) {
  const [chosen, setChosen] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setChosen(null);
  }, [open]);

  const close = (next: boolean) => {
    if (!busy) onOpenChange(next);
  };

  const remove = async () => {
    if (!chosen) return;
    setBusy(true);
    try {
      await onRemove(chosen);
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent onClose={() => close(false)} className="flex max-h-dialog-max-h flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {chosen ? t('orders.remove_confirm_title', { item: chosen.item_name }) : t('orders.remove_sent')}
          </DialogTitle>
          <DialogDescription>{t(chosen ? 'orders.remove_confirm_body' : 'orders.remove_sent_help')}</DialogDescription>
        </DialogHeader>
        {!chosen && (
          <ul className="min-h-0 flex-1 overflow-y-auto px-6 pb-2">
            {items.map((item) => (
              <li key={item.name} className="flex min-h-16 items-center gap-3 border-b border-border py-2">
                <span className="w-7 shrink-0 text-sm font-semibold text-foreground tabular-nums">{item.qty}</span>
                <span dir="auto" className="min-w-0 flex-1 break-words text-base font-medium text-foreground">
                  {item.item_name}
                </span>
                <Button
                  variant="outline"
                  size="lg"
                  className="shrink-0"
                  aria-label={t('orders.reduce_qty_of', { item: item.item_name })}
                  onClick={() => setChosen(item)}
                >
                  {t('orders.remove_one')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter className="shrink-0">
          {chosen ? (
            <>
              <Button variant="outline" size="lg" onClick={() => setChosen(null)} disabled={busy}>
                {t('orders.keep')}
              </Button>
              <DangerButton icon={Trash2} size="lg" onClick={remove} disabled={busy}>
                {busy ? <Spinner className="h-4 w-4" hideMessage message={t('common.loading')} /> : t('orders.remove')}
              </DangerButton>
            </>
          ) : (
            <Button variant="outline" size="lg" onClick={() => close(false)}>
              {t('common.close')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
