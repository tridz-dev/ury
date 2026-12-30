import { useEffect, useState } from 'react';
import { call } from '@ury/core';
import { memberIdentifyMethod } from '../lib/member-lookup';

/** Member found by the installed app's identify method (see lib/member-lookup.ts). */
export interface AttachedMember {
  member_ref: string;
  tier?: string | null;
  display_name?: string | null;
  phone_masked?: string | null;
}

export type AttachBy = { card_token: string } | { phone: string };

const ERROR_TEXT: Record<string, string> = {
  NOT_FOUND: 'No member found.',
  RATE_LIMITED: 'Too many lookups. Wait a minute and try again.',
  card_token_used: 'This card code was already used. Ask the guest to refresh their card.',
  phone_needs_staff: 'Phone lookup needs a signed-in staff user.',
};

function errorText(err: unknown): string {
  const e = err as { code?: string; details?: { reason?: string }; message?: string; error?: { code?: string; details?: { reason?: string }; message?: string } };
  const body = e?.error || e;
  const reason = body?.details?.reason;
  if (reason && ERROR_TEXT[reason]) return ERROR_TEXT[reason];
  if (body?.code && ERROR_TEXT[body.code]) return ERROR_TEXT[body.code];
  return body?.message || 'Could not attach the member';
}

/** Identify a member by scanned card code or phone; with `order`, the order is handed off to the member's app. */
export async function attachMember(by: AttachBy, order?: string): Promise<AttachedMember> {
  const method = memberIdentifyMethod();
  if (!method) throw new Error('Member lookup is not available');
  const res = (await call.post(method, { ...by, ...(order ? { order } : {}) })) as {
    message?: AttachedMember & { error?: unknown };
    error?: unknown;
  };
  const err = res?.error || res?.message?.error;
  if (err) throw { error: err };
  return res.message as AttachedMember;
}

interface AttachMemberDialogProps {
  open: boolean;
  order?: string;
  onClose: () => void;
  onAttached?: (member: AttachedMember) => void;
  submit?: typeof attachMember;
}

type Method = 'scan' | 'phone';

const AttachMemberDialog = ({ open, order, onClose, onAttached, submit = attachMember }: AttachMemberDialogProps) => {
  const [method, setMethod] = useState<Method>('scan');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [member, setMember] = useState<AttachedMember | null>(null);

  useEffect(() => {
    if (open) {
      setMethod('scan');
      setValue('');
      setError(null);
      setMember(null);
    }
  }, [open]);

  if (!open) return null;

  const clean = method === 'phone' ? value.replace(/[^\d+]/g, '') : value.trim();
  const valid = clean.length >= 4;

  const confirm = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const found = await submit(method === 'scan' ? { card_token: clean } : { phone: clean }, order);
      setMember(found);
      onAttached?.(found);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" role="dialog" aria-modal="true" aria-labelledby="attach-member-title">
      <div className="w-full max-w-sm rounded-lg bg-white p-4 shadow-lg">
        <h2 id="attach-member-title" className="text-lg font-semibold">Attach member</h2>
        {member ? (
          <div className="mt-3 space-y-1" data-testid="attached-member">
            <p className="font-medium">{member.display_name || member.member_ref}</p>
            <p className="text-sm text-gray-600">{[member.tier, member.phone_masked].filter(Boolean).join(' · ')}</p>
            <div className="mt-4 flex justify-end">
              <button type="button" className="rounded bg-gray-900 px-3 py-1.5 text-white" onClick={onClose}>Done</button>
            </div>
          </div>
        ) : (
          <form
            className="mt-3 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            <div role="radiogroup" aria-label="Identify by" className="flex gap-3">
              {(['scan', 'phone'] as Method[]).map((m) => (
                <label key={m} className="flex items-center gap-1 text-sm">
                  <input type="radio" name="attach-method" checked={method === m} onChange={() => { setMethod(m); setValue(''); setError(null); }} />
                  {m === 'scan' ? 'Scan card' : 'Phone'}
                </label>
              ))}
            </div>
            <label className="block text-sm">
              {method === 'scan' ? 'Card code' : 'Phone number'}
              <input
                autoFocus
                className="mt-1 w-full rounded border px-2 py-1.5"
                inputMode={method === 'phone' ? 'tel' : 'text'}
                autoComplete="off"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded border px-3 py-1.5" onClick={onClose}>Cancel</button>
              <button type="submit" className="rounded bg-gray-900 px-3 py-1.5 text-white disabled:opacity-50" disabled={!valid || busy}>
                {busy ? 'Looking up...' : 'Attach'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default AttachMemberDialog;
