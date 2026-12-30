import { useEffect, useRef, useState } from 'react';
import { Button } from '@ury/ui';
import { call, parseFrappeError } from '@ury/core';
import { t } from '../i18n';

const RELEASE_METHOD = 'ury.ury.api.fire_gate.mark_paid';

interface ReleaseHeldOrderDialogProps {
  open: boolean;
  invoice: string;
  orderNumber?: string | null;
  onClose: () => void;
  onReleased: () => void;
}

/**
 * Confirms sending an order that waits for payment to the kitchen. The server
 * method only releases the held tickets; it records no payment, so the texts
 * must not say the bill is paid.
 */
const ReleaseHeldOrderDialog = ({ open, invoice, orderNumber, onClose, onReleased }: ReleaseHeldOrderDialogProps) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set synchronously: `busy` lags a fast second tap.
  const sending = useRef(false);

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  if (!open) return null;

  const confirm = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await call.post(RELEASE_METHOD, { invoice });
      onReleased();
    } catch (err) {
      setError(parseFrappeError(err, t('release_held.failed')));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="release-held-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-sm rounded-lg bg-white p-4 shadow-lg">
        <h2 id="release-held-title" className="mb-2 text-lg font-semibold">
          {t('release_held.title')} {orderNumber ? `#${orderNumber}` : ''}
        </h2>
        <p className="mb-2 text-sm text-gray-700">{t('release_held.body')}</p>
        <p className="mb-3 text-sm font-medium text-gray-900">{t('release_held.not_a_payment')}</p>
        {error && (
          <p role="alert" className="mb-2 text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button onClick={confirm} disabled={busy}>
            {busy ? t('release_held.sending') : t('release_held.action')}
          </Button>
        </div>
      </div>
    </div>
  );
};

export default ReleaseHeldOrderDialog;
