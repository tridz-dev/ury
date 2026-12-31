import { call } from '@ury/core'
import type { ModesResponse, PublicEntry } from '../modes/types'
import type { PortalMode } from './entry'

const REGISTRY = 'ury.ury.api.service_mode_registry'
const MODES = 'ury.ury.api.self_ordering_modes'

interface FrappeResponse<T> {
  message: T
}

/** `modes.list` for a branch, or for an open session (filtered by its context). */
export async function getServiceModes(args: { branch?: string | null; session?: string | null }): Promise<ModesResponse> {
  const params: Record<string, string> = {}
  if (args.branch) params.branch = args.branch
  if (args.session) params.session = args.session
  const response = await call.get<FrappeResponse<ModesResponse>>(`${REGISTRY}.get_service_modes`, params)
  return response.message
}

/** What the guest chose in the last session, for a new one that replaces it. */
let bound: { session: string; mode: string; fields?: Record<string, unknown> | null } | null = null

/** Bind a service mode (and its fields) to an Active session before the order is placed. */
export async function setSessionServiceMode(
  session: string,
  serviceMode: string,
  modeFields?: Record<string, unknown> | null,
): Promise<{ order_type: string; service_mode?: string }> {
  const response = await call.post<FrappeResponse<{ order_type: string; service_mode?: string }>>(
    `${MODES}.set_session_service_mode`,
    { session, service_mode: serviceMode, ...(modeFields ? { mode_fields: JSON.stringify(modeFields) } : {}) },
  )
  bound = { session, mode: serviceMode, fields: modeFields }
  return response.message
}

/** Session `to` replaces the expired `from`: bind the mode chosen there, if any. */
export async function repeatServiceMode(from: string, to: string): Promise<void> {
  if (bound?.session === from) await setSessionServiceMode(to, bound.mode, bound.fields)
}

/** The web portal still opens its session by order type; a registry mode maps onto it. */
export function portalModeFor(entry: PublicEntry): PortalMode | null {
  if (entry.code === 'DELIVERY') return 'delivery'
  if (entry.group === 'TAKEAWAY' || entry.code === 'PICKUP' || entry.code === 'COUNTER') return 'takeaway'
  return null
}

/** Flattened enabled rows, the shape the kiosk flow takes. */
export function modeRows(modes: ModesResponse | null): { code: string; enabled: boolean }[] | null {
  if (!modes) return null
  return modes.groups.flatMap((g) => g.modes.map((m) => ({ code: m.code, enabled: m.available })))
}
