import { parseFrappeError } from '@ury/core';

/**
 * A staff order refused by the service-mode registry gate in `sync_order`
 * (`check_staff_order_mode`). The server sends the structured
 * `error_payload` next to the usual message; the POS reads the code and
 * `can_override` from it and never matches on message text.
 *
 * Who may override is configured on the URY Self Ordering Profile
 * (`staff_mode_override_role`); the server decides `can_override` for the
 * current user, the POS only follows it.
 */
export interface ServiceModeRefusal {
  code: string;
  message: string;
  orderType: string | null;
  modes: string | null;
  overrideRole: string | null;
  canOverride: boolean;
  reasonGiven: boolean;
}

const SERVICE_MODE_CODE = /^SM_[A-Z_]+$/;

export function parseServiceModeRefusal(error: unknown): ServiceModeRefusal | null {
  if (!error || typeof error !== 'object') return null;
  const payload = (error as { error_payload?: unknown }).error_payload;
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const code = typeof p.code === 'string' ? p.code : '';
  if (!SERVICE_MODE_CODE.test(code)) return null;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    code,
    message: parseFrappeError(error, code),
    orderType: str(p.order_type),
    modes: str(p.modes),
    overrideRole: str(p.override_role),
    canOverride: p.can_override === true,
    reasonGiven: p.reason_given === true,
  };
}
