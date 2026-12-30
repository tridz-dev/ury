/**
 * The self-order service worker is opt-in: it is registered, in production
 * builds only, when the ordering context says `offline_menu_enabled`. Otherwise
 * any worker already registered under /ury/order/ is unregistered.
 * Site config `ury_order_sw_disabled` (exposed by ury/www/order.py as
 * window.ury_order_sw === "off") overrides the setting; the worker URL itself
 * then serves a self-unregistering stub.
 */
export const ORDER_SW_URL = '/ury/order/sw.js'
export const ORDER_SW_SCOPE = '/ury/order/'

interface Env {
  enabled: boolean
  prod: boolean
  flag: string | undefined
  path: string
  sw: ServiceWorkerContainer | undefined
}

export type SwAction = 'register' | 'unregister' | 'none'

export function swAction(env: Pick<Env, 'enabled' | 'prod' | 'flag' | 'path'> & { supported: boolean }): SwAction {
  if (!env.supported) return 'none'
  if (!env.enabled || env.flag === 'off') return 'unregister'
  if (!env.prod) return 'none'
  // Only the canonical route sits inside the worker scope.
  return env.path.startsWith(ORDER_SW_SCOPE) || env.path === '/ury/order' ? 'register' : 'none'
}

export async function setupOrderServiceWorker(env: Env): Promise<SwAction> {
  const action = swAction({ enabled: env.enabled, prod: env.prod, flag: env.flag, path: env.path, supported: !!env.sw })
  if (!env.sw) return action
  try {
    if (action === 'register') await env.sw.register(ORDER_SW_URL, { scope: ORDER_SW_SCOPE })
    if (action === 'unregister') {
      const regs = await env.sw.getRegistrations()
      await Promise.all(regs.filter((r) => r.scope.includes(ORDER_SW_SCOPE)).map((r) => r.unregister()))
    }
  } catch {
    // A failed registration must never break ordering.
  }
  return action
}

/** Applies the setting once the page has loaded, so the worker never competes with the first render. */
export function applyOrderServiceWorker(enabled: boolean): void {
  const run = () => void setupOrderServiceWorker(pageEnv(enabled))
  if (document.readyState === 'complete') run()
  else window.addEventListener('load', run, { once: true })
}

function pageEnv(enabled: boolean): Env {
  return {
    enabled,
    prod: import.meta.env.PROD,
    flag: (window as unknown as { ury_order_sw?: string }).ury_order_sw,
    path: window.location.pathname,
    sw: 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
  }
}
