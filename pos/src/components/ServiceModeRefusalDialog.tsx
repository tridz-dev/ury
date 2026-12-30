import { useEffect, useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import { Button } from '@ury/ui';
import { t } from '../i18n';
import type { ServiceModeRefusal } from '../lib/service-mode-refusal';

interface ServiceModeRefusalDialogProps {
  refusal: ServiceModeRefusal | null;
  /** Resend the order with this override reason; reject to keep the dialog open. */
  onOverride: (reason: string) => Promise<void>;
  onClose: () => void;
}

/**
 * Shown when sync_order refuses a staff order because its service mode is
 * disabled for the branch. Users holding the override role configured on the
 * self-ordering profile get a reason field and can resend; everyone else only
 * sees why the order was refused.
 */
const ServiceModeRefusalDialog = ({ refusal, onOverride, onClose }: ServiceModeRefusalDialogProps) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set synchronously: `busy` lags a fast second tap, which would resend the order.
  const sending = useRef(false);

  useEffect(() => {
    setReason('');
    setError(null);
    setBusy(false);
  }, [refusal]);

  if (!refusal) return null;

  const submit = async () => {
    const trimmed = reason.trim();
    if (!trimmed || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await onOverride(trimmed);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('service_mode_refusal.override_failed'));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sm-refusal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-lg">
        <div className="mb-3 flex items-start gap-3">
          <div className="rounded-full bg-red-50 p-2 text-red-600">
            <Ban className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2 id="sm-refusal-title" className="text-lg font-semibold text-gray-900">
              {t('service_mode_refusal.title')}
            </h2>
            <p className="mt-1 text-sm text-gray-700" data-testid="sm-refusal-message">
              {refusal.message}
            </p>
            {refusal.modes && (
              <p className="mt-1 text-xs text-gray-500">
                {t('service_mode_refusal.modes', { modes: refusal.modes })}
              </p>
            )}
          </div>
        </div>

        {refusal.canOverride ? (
          <>
            <label htmlFor="sm-override-reason" className="mb-1 block text-sm font-medium text-gray-800">
              {t('service_mode_refusal.reason_label')}
            </label>
            <textarea
              id="sm-override-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('service_mode_refusal.reason_placeholder')}
              className="mb-2 w-full rounded border border-gray-300 p-2 text-sm"
              rows={3}
              autoFocus
            />
            <p className="mb-3 text-xs text-gray-500">{t('service_mode_refusal.override_hint')}</p>
          </>
        ) : (
          <p className="mb-3 text-sm text-gray-600" data-testid="sm-refusal-no-override">
            {refusal.reasonGiven && refusal.overrideRole
              ? t('service_mode_refusal.override_denied', { role: refusal.overrideRole })
              : t('service_mode_refusal.ask_manager')}
          </p>
        )}

        {error && (
          <p role="alert" className="mb-2 text-sm text-red-600">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {refusal.canOverride ? t('common.cancel') : t('service_mode_refusal.ok')}
          </Button>
          {refusal.canOverride && (
            <Button onClick={submit} disabled={busy || !reason.trim()}>
              {busy ? t('service_mode_refusal.sending') : t('service_mode_refusal.override_send')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ServiceModeRefusalDialog;
