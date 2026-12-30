/**
 * Request routing for the self-order service worker (sw.ts).
 *
 * Pure function so it can be unit tested without a worker. Anything not
 * matched explicitly goes to the network untouched: orders, payments,
 * sign-in, member data, sessions and every non-GET request are never cached.
 */

export type Strategy = 'network' | 'stale-while-revalidate' | 'cache-first'

export interface RouteRequest {
  url: string
  method: string
  /** Request.mode; navigations always go to the network (page carries a CSRF token). */
  mode?: string
}

/** Read-only menu methods whose JSON may be served stale while it refreshes. */
const MENU_METHODS = new Set([
  'ury.ury.api.self_ordering.get_customer_menu',
  'ury.ury.api.self_ordering.get_customer_product',
  'ury.ury.api.self_ordering.get_web_branches',
])

/** Belt and braces: a method whose name contains one of these is never cached. */
const NEVER_CACHE = /order|pay|auth|login|logout|otp|member|session|checkout|cart|token|redeem|reward|identify|card|bill/i

const IMAGE_VARIANT = /^\/files\/_img\/[0-9a-f]{8,}\/w\d+\.webp$/
/** Vite output: /assets/ury/order/assets/<name>-<hash>.<ext> */
const HASHED_ASSET = /^\/assets\/ury\/order\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(js|css|woff2?|svg|png|webp|jpg)$/

export function menuMethodName(pathname: string): string | null {
  const m = /^\/api\/method\/([A-Za-z0-9_.]+)$/.exec(pathname)
  return m ? m[1] : null
}

export function chooseStrategy(req: RouteRequest, origin: string): Strategy {
  if (req.method.toUpperCase() !== 'GET') return 'network'
  if (req.mode === 'navigate') return 'network'
  let url: URL
  try {
    url = new URL(req.url, origin)
  } catch {
    return 'network'
  }
  if (url.origin !== origin) return 'network'

  const method = menuMethodName(url.pathname)
  if (method !== null) {
    if (!MENU_METHODS.has(method)) return 'network'
    // get_customer_menu carries "session" as a query parameter: it is a
    // lookup key, not a credential, and the method name is allow-listed.
    const short = method.slice(method.lastIndexOf('.') + 1).replace(/^get_customer_/, '')
    return NEVER_CACHE.test(short) ? 'network' : 'stale-while-revalidate'
  }
  if (url.pathname.startsWith('/api/')) return 'network'
  if (IMAGE_VARIANT.test(url.pathname)) return 'stale-while-revalidate'
  if (HASHED_ASSET.test(url.pathname)) return 'cache-first'
  return 'network'
}

/** Cache bucket per strategy; the build version is part of every name. */
export function cacheNames(version: string) {
  return {
    assets: `ury-order-assets-${version}`,
    menu: `ury-order-menu-${version}`,
    images: `ury-order-img-${version}`,
  }
}

export function cacheFor(strategy: Strategy, url: string, origin: string, version: string): string | null {
  const names = cacheNames(version)
  if (strategy === 'cache-first') return names.assets
  if (strategy === 'stale-while-revalidate') {
    return new URL(url, origin).pathname.startsWith('/files/') ? names.images : names.menu
  }
  return null
}

/** Old caches (any other version) are deleted on activate. */
export function isStaleCache(name: string, version: string): boolean {
  return name.startsWith('ury-order-') && !Object.values(cacheNames(version)).includes(name)
}

/**
 * Only complete same-origin successes are stored (no opaque, partial or error
 * bodies). Frappe marks every /api/method response no-store, so the
 * allow-listed menu methods skip the Cache-Control check (honourCacheControl
 * false); files and assets keep it.
 */
export function isCacheable(
  res: { ok: boolean; status: number; type: string; headers: { get(n: string): string | null } },
  honourCacheControl = true,
): boolean {
  if (!res.ok || res.status !== 200 || res.type === 'opaque') return false
  if (!honourCacheControl) return true
  const cc = res.headers.get('Cache-Control') || ''
  return !/no-store|private/i.test(cc)
}
