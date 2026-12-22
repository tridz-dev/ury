import { useState } from 'react';
import { call } from '@ury/core';

const COLLECT_METHOD = 'ury.ury.api.collect_order.collect_order';

interface CollectOrderDialogProps {
  isOpen: boolean;
  invoice: string;
  orderNumber?: string | null;
  onClose: () => void;
  onCollected: (invoice: string) => void;
}

/** Hand an order over against its 4-digit collection code (T-SM6). */
const CollectOrderDialog = ({ isOpen, invoice, orderNumber, onClose, onCollected }: CollectOrderDialogProps) => {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await call.post(COLLECT_METHOD, { invoice, code });
      setCode('');
      onCollected(invoice);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Wrong collection code');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-label="Collect order" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <form onSubmit={submit} className="w-80 rounded-lg bg-white p-4 shadow-lg">
        <h2 className="mb-2 text-lg font-semibold">Collect order {orderNumber ? `#${orderNumber}` : ''}</h2>
        <label className="block text-sm" htmlFor="collect-code">Collection code</label>
        <input
          id="collect-code"
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          pattern="[0-9]{4}"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          className="mt-1 w-full rounded border px-2 py-1 text-center text-2xl tracking-widest"
        />
        {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded border px-3 py-1">Cancel</button>
          <button type="submit" disabled={busy || code.length !== 4} className="rounded bg-black px-3 py-1 text-white disabled:opacity-50">
            Collected
          </button>
        </div>
      </form>
    </div>
  );
};

export default CollectOrderDialog;
