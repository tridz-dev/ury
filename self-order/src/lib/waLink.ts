import type { PortalOtp } from './api'
import type { VerifiedPhone } from './otpSession'

/**
 * One-tap WhatsApp links. The ordering site's /w/<token> route checks a signed
 * link, keeps a limited session in an HttpOnly cookie and redirects here. It
 * also sets a readable hint cookie (no secret) so this page asks for the
 * session only when there is one. The session endpoint hands back phone +
 * token, which the page uses exactly like a verify_otp result.
 */
export const WA_SESSION_METHOD = '/api/method/urysquare.wa_links.session'
export const WA_HINT_COOKIE = 'urysquare_wa_hint'

/**
 * Read-only account endpoints for an order link opened before a branch is chosen (no portal session, so no server-named endpoints
 * yet). Only the order list: no reorder or cancel until the member picks a branch and the portal names its own endpoints.
 */
export const WA_READONLY_OTP: PortalOtp = {
  enabled: true,
  request: 'urysquare.otp.request_otp',
  verify: 'urysquare.otp.verify_otp',
  account: { orders: 'urysquare.account.list_my_orders' },
}

/** The order ref of an order or receipt link this page was opened with, while a link session hint exists; else null. */
export function linkOrderRef(dest: WaDestination | null, cookie?: string): string | null {
  if (!dest || (dest.kind !== 'order' && dest.kind !== 'receipt')) return null
  return hasWaHint(cookie) ? dest.ref : null
}

export type WaDestination =
  | { kind: 'order' | 'receipt' | 'voucher'; ref: string }
  | { kind: 'points' | 'card' }

const REF_PARAMS = ['order', 'receipt', 'voucher'] as const
const VIEWS: readonly string[] = ['points', 'card']

/** The destination a /w redirect named in the query string, or null. */
export function parseWaDestination(search: string): WaDestination | null {
  const params = new URLSearchParams(search)
  for (const kind of REF_PARAMS) {
    const ref = (params.get(kind) ?? '').trim()
    if (ref) return { kind, ref: ref.slice(0, 140) }
  }
  const view = params.get('view') ?? ''
  return VIEWS.includes(view) ? { kind: view as 'points' | 'card' } : null
}

/** The query string without the destination params, so the page keeps a clean URL once it has read them. */
export function stripWaDestination(search: string): string {
  const params = new URLSearchParams(search)
  for (const kind of REF_PARAMS) params.delete(kind)
  if (VIEWS.includes(params.get('view') ?? '')) params.delete('view')
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

export function hasWaHint(cookie: string = typeof document === 'undefined' ? '' : document.cookie): boolean {
  return cookie.split(';').some((c) => c.trim().startsWith(WA_HINT_COOKIE + '='))
}

let pending: Promise<VerifiedPhone | null> | null = null

/** The link session for this browser, or null (no hint, signed out, network error). One request per page load; never throws. */
export function loadWaSession(fetcher: typeof fetch = fetch): Promise<VerifiedPhone | null> {
  if (!hasWaHint()) return Promise.resolve(null)
  if (!pending) {
    pending = fetcher(WA_SESSION_METHOD, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(async (res) => {
        if (!res.ok) return null
        const m = ((await res.json()) as { message?: Record<string, unknown> } | null)?.message
        if (!m || m.signed_in !== true || typeof m.phone !== 'string' || typeof m.token !== 'string') return null
        const member = m.member && typeof m.member === 'object' ? (m.member as VerifiedPhone['member']) : null
        const name = typeof m.name === 'string' && m.name.trim() ? m.name.trim().slice(0, 60) : null
        return { phone: m.phone, token: m.token, member, name, via: 'wa' as const }
      })
      .catch(() => null)
  }
  return pending
}

// Read once, before a portal step (branch or mode picker) rewrites the query string. The branch picker reloads the page, so the
// destination is also kept in sessionStorage (this tab only, no secret) for a few minutes until it is taken.
let initial: WaDestination | null | undefined
export const WA_DEST_STORAGE_KEY = 'urysquare_wa_dest'
const DEST_TTL_MS = 10 * 60 * 1000

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

function saveDest(d: WaDestination) {
  try {
    storage()?.setItem(WA_DEST_STORAGE_KEY, JSON.stringify({ d, at: Date.now() }))
  } catch {
    // memory only
  }
}

function loadDest(now: number = Date.now()): WaDestination | null {
  try {
    const raw = storage()?.getItem(WA_DEST_STORAGE_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as { d?: unknown; at?: unknown }
    if (typeof v?.at !== 'number' || now - v.at > DEST_TTL_MS || now < v.at) {
      storage()?.removeItem(WA_DEST_STORAGE_KEY)
      return null
    }
    const d = v.d as { kind?: unknown; ref?: unknown } | null
    if (!d || typeof d.kind !== 'string') return null
    const search = typeof d.ref === 'string' ? `?${d.kind}=${encodeURIComponent(d.ref)}` : `?view=${d.kind}`
    return parseWaDestination(search)
  } catch {
    return null
  }
}

/** The destination this page load was opened with (the URL is cleaned on first read), or one kept from a reload; null once taken. */
export function peekWaDestination(): WaDestination | null {
  if (initial === undefined) {
    initial = typeof window === 'undefined' ? null : parseWaDestination(window.location.search)
    if (initial) {
      saveDest(initial)
      try {
        window.history.replaceState(null, '', `${window.location.pathname}${stripWaDestination(window.location.search)}`)
      } catch {
        // kept in memory either way
      }
    } else {
      initial = loadDest()
    }
  }
  return initial
}

export function takeWaDestination(): WaDestination | null {
  const d = peekWaDestination()
  initial = null
  try {
    storage()?.removeItem(WA_DEST_STORAGE_KEY)
  } catch {
    // nothing kept
  }
  return d
}

/** Tests only. */
export function resetWaLinkForTest(keepStorage = false) {
  pending = null
  initial = undefined
  if (!keepStorage) {
    try {
      storage()?.removeItem(WA_DEST_STORAGE_KEY)
    } catch {
      // nothing kept
    }
  }
}
