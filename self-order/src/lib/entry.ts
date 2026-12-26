/**
 * Entry parameters of the self-order page.
 *
 * - `?t=<token>`: table or pickup QR, resolved by the server (unchanged).
 * - `?mode=takeaway|delivery&branch=<name>` (or `&profile=<name>`): the web
 *   portal. No token is involved; the server opens a "Web" session.
 */
export type PortalMode = 'takeaway' | 'delivery'

/** Order type names as the server knows them. */
export type WebOrderType = 'Take Away' | 'Delivery'

export const MODE_TO_ORDER_TYPE: Record<PortalMode, WebOrderType> = {
  takeaway: 'Take Away',
  delivery: 'Delivery',
}

export interface EntryParams {
  token: string | null
  mode: PortalMode | null
  /** Branch or profile name to open a web session for. */
  target: string | null
  /** `view=status` marks the full page load that follows a placed order. */
  view: 'status' | null
}

export function parseEntry(search: string): EntryParams {
  const params = new URLSearchParams(search)
  const rawMode = (params.get('mode') ?? '').toLowerCase()
  const mode: PortalMode | null =
    rawMode === 'takeaway' || rawMode === 'pickup' ? 'takeaway' : rawMode === 'delivery' ? 'delivery' : null
  return {
    token: params.get('t'),
    mode,
    target: params.get('profile') || params.get('branch') || null,
    view: params.get('view') === 'status' ? 'status' : null,
  }
}

/** Query string for a portal entry, optionally marked as the status view. */
export function buildEntrySearch(entry: Pick<EntryParams, 'mode' | 'target'>, view?: 'status'): string {
  const params = new URLSearchParams()
  if (entry.mode) params.set('mode', entry.mode)
  if (entry.target) params.set('branch', entry.target)
  if (view) params.set('view', view)
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}
