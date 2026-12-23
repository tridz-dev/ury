/// <reference lib="webworker" />
/**
 * Self-order service worker, built by vite as /assets/ury/order/sw.js and
 * served at /ury/order/sw.js (ury/www/order_sw.py) so its scope is /ury/order/.
 * Routing rules live in routing.ts; the cache names carry the build version so
 * a new build drops the old caches on activate.
 */
import { cacheFor, chooseStrategy, isCacheable, isStaleCache } from './routing'

declare const self: ServiceWorkerGlobalScope
declare const __ORDER_SW_VERSION__: string

const VERSION = __ORDER_SW_VERSION__
const MAX_IMAGES = 300

self.addEventListener('install', () => {
  void self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(names.filter((n) => isStaleCache(n, VERSION)).map((n) => caches.delete(n)))
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  const origin = self.location.origin
  const strategy = chooseStrategy({ url: req.url, method: req.method, mode: req.mode }, origin)
  const cacheName = cacheFor(strategy, req.url, origin, VERSION)
  if (strategy === 'network' || !cacheName) return
  const honour = !new URL(req.url).pathname.startsWith('/api/')
  event.respondWith(strategy === 'cache-first' ? cacheFirst(req, cacheName) : staleWhileRevalidate(event, req, cacheName, honour))
})

async function cacheFirst(req: Request, cacheName: string): Promise<Response> {
  const cache = await caches.open(cacheName)
  const hit = await cache.match(req)
  if (hit) return hit
  const res = await fetch(req)
  if (isCacheable(res)) await cache.put(req, res.clone())
  return res
}

async function staleWhileRevalidate(event: FetchEvent, req: Request, cacheName: string, honour: boolean): Promise<Response> {
  const cache = await caches.open(cacheName)
  const hit = await cache.match(req)
  const refresh = fetch(req).then(async (res) => {
    if (isCacheable(res, honour)) {
      await cache.put(req, res.clone())
      if (cacheName.includes('-img-')) await trim(cache, MAX_IMAGES)
    }
    return res
  })
  if (hit) {
    event.waitUntil(refresh.catch(() => undefined))
    return hit
  }
  return refresh
}

async function trim(cache: Cache, max: number): Promise<void> {
  const keys = await cache.keys()
  for (const key of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(key)
}
