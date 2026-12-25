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
        return { phone: m.phone, token: m.token, member, via: 'wa' as const }
      })
      .catch(() => null)
  }
  return pending
}

// Read once, before a portal step (branch or mode picker) rewrites the query string.
let initial: WaDestination | null | undefined

/** The destination this page load was opened with (the URL is cleaned on first read); null once taken. */
export function peekWaDestination(): WaDestination | null {
  if (initial === undefined) {
    initial = typeof window === 'undefined' ? null : parseWaDestination(window.location.search)
    if (initial) {
      try {
        window.history.replaceState(null, '', `${window.location.pathname}${stripWaDestination(window.location.search)}`)
      } catch {
        // kept in memory either way
      }
    }
  }
  return initial
}

export function takeWaDestination(): WaDestination | null {
  const d = peekWaDestination()
  initial = null
  return d
}

/** Tests only. */
export function resetWaLinkForTest() {
  pending = null
  initial = undefined
}
