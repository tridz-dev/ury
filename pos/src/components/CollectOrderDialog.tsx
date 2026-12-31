import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@ury/ui';
import { call, formatCurrency, parseFrappeError } from '@ury/core';
import { t } from '../i18n';

const COLLECT_METHOD = 'ury.ury.api.collect_order.collect_order';

interface CollectOrderDialogProps {
  isOpen: boolean;
  invoice: string;
  orderNumber?: string | null;
  /** False when the order has no collection code: staff only confirm the handover. */
  needsCode: boolean;
  /** Money still to take. The order is handed over only after that. */
  toPay?: number;
  onPay?: () => void;
  onClose: () => void;
  onCollected: (invoice: string) => void;
}

/** Hand an order over against its 4-digit collection code, or on a plain confirmation when it has none. */
const CollectOrderDialog = ({
  isOpen,
  invoice,
  orderNumber,
  needsCode,
  toPay = 0,
  onPay,
  onClose,
  onCollected,
}: CollectOrderDialogProps) => {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set synchronously: `busy` lags a fast second tap.
  const sending = useRef(false);
  const unpaid = !needsCode && toPay > 0;

  useEffect(() => {
    if (!isOpen) return;
    setCode('');
    setError(null);
  }, [isOpen, invoice]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (unpaid || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await call.post(COLLECT_METHOD, needsCode ? { invoice, code } : { invoice });
      onCollected(invoice);
    } catch (err) {
      setError(parseFrappeError(err, t('collect_order.failed')));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              {t('collect_order.title')} {orderNumber ? <bdi>#{orderNumber}</bdi> : null}
            </DialogTitle>
            {!needsCode && (
              <DialogDescription>
                {unpaid ? t('collect_order.to_pay', { amount: formatCurrency(toPay) }) : t('collect_order.confirm')}
              </DialogDescription>
            )}
          </DialogHeader>
          <div className="px-6">
            {needsCode && (
              <>
                <label className="mb-1 block text-sm text-foreground" htmlFor="collect-code">
                  {t('collect_order.code')}
                </label>
                <Input
                  id="collect-code"
                  dir="ltr"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  className="mb-3 text-center"
                />
              </>
            )}
            {error && (
              <p role="alert" className="mb-3 text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            {!unpaid && (
              <Button type="submit" size="lg" disabled={busy || (needsCode && code.length !== 4)}>
                {busy ? t('collect_order.sending') : t('collect_order.action')}
              </Button>
            )}
            {unpaid && onPay && (
              <Button type="button" size="lg" onClick={onPay}>
                {t('orders.pay')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default CollectOrderDialog;
