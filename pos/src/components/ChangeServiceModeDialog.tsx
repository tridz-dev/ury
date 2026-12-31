import { useEffect, useState } from 'react';
import { call } from '@ury/core';
import ModeBadge, { MODE_LABELS, type ServiceModeCode } from './ModeBadge';

/** Staff moves allowed by `ury.ury.api.change_service_mode` (DELIVERY never offered). */
export const ALLOWED_TARGETS: Record<string, ServiceModeCode[]> = {
  TABLE: ['COUNTER'],
  COUNTER: ['TABLE', 'PICKUP'],
  PICKUP: ['COUNTER'],
};

export interface ChangeServiceModeResult {
  invoice: string;
  from: string;
  service_mode: ServiceModeCode;
  order_type: string;
  grand_total: number;
  kot_banner: string;
  reprint: string;
}

export async function changeServiceMode(invoice: string, serviceMode: string, reason: string) {
  const res = (await call.post('ury.ury.api.change_service_mode.change_service_mode', {
    invoice,
    service_mode: serviceMode,
    reason,
  })) as { message: ChangeServiceModeResult };
  return res.message;
}

interface ChangeServiceModeDialogProps {
  open: boolean;
  invoice: string;
  currentMode: string;
  hasTable?: boolean;
  onClose: () => void;
  onChanged?: (result: ChangeServiceModeResult) => void;
  submit?: typeof changeServiceMode;
}

const ChangeServiceModeDialog = ({
  open,
  invoice,
  currentMode,
  hasTable = false,
  onClose,
  onChanged,
  submit = changeServiceMode,
}: ChangeServiceModeDialogProps) => {
  const current = (currentMode || '').toUpperCase();
  const targets = (ALLOWED_TARGETS[current] || []).filter((m) => m !== 'TABLE' || hasTable);
  const [target, setTarget] = useState<string>('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setTarget(targets[0] || '');
      setReason('');
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, current]);

  if (!open) return null;

  const confirm = async () => {
    if (!target || !reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const result = await submit(invoice, target, reason.trim());
      onChanged?.(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the service mode');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-label="Change mode" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="w-full max-w-sm rounded-lg bg-white p-4 shadow-lg">
        <h2 className="mb-2 text-lg font-semibold">Change mode</h2>
        <p className="mb-3 text-sm">
          Now: <ModeBadge mode={current} />
        </p>
        {targets.length === 0 ? (
          <p className="text-sm text-gray-600">This order's mode cannot be changed here.</p>
        ) : (
          <>
            <div className="mb-3 flex gap-2" role="radiogroup" aria-label="New mode">
              {targets.map((code) => (
                <button
                  key={code}
                  type="button"
                  role="radio"
                  aria-checked={target === code}
                  onClick={() => setTarget(code)}
                  className={`rounded border px-3 py-1 text-sm ${target === code ? 'border-primary bg-primary-tint' : 'border-gray-300'}`}
                >
                  {MODE_LABELS[code]}
                </button>
              ))}
            </div>
            <label className="mb-1 block text-sm" htmlFor="change-mode-reason">
              Reason
            </label>
            <textarea
              id="change-mode-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="mb-2 w-full rounded border border-gray-300 p-2 text-sm"
              rows={2}
            />
            <p className="mb-2 text-xs text-gray-500">The KOT is reprinted with a CHANGED banner and taxes are recalculated.</p>
          </>
        )}
        {error && (
          <p role="alert" className="mb-2 text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded px-3 py-1 text-sm">
            Cancel
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={busy || !target || !reason.trim()}
            className="rounded bg-primary px-3 py-1 text-sm text-white disabled:opacity-50"
          >
            Change mode
          </button>
        </div>
      </div>
    </div>
  );
};

export default ChangeServiceModeDialog;
