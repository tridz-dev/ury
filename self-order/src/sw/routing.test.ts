import { describe, expect, it, vi } from 'vitest'
import { cacheFor, chooseStrategy, isCacheable, isStaleCache } from './routing'
import { setupOrderServiceWorker, swAction } from './register'

const O = 'https://ury.example.test'
const M = 'ury.ury.api.self_ordering'
const get = (url: string, mode = 'cors') => chooseStrategy({ url, method: 'GET', mode }, O)

describe('chooseStrategy', () => {
  it('serves menu JSON stale while revalidating', () => {
    expect(get(`${O}/api/method/${M}.get_customer_menu?session=abc`)).toBe('stale-while-revalidate')
    expect(get(`/api/method/${M}.get_customer_product?session=a&item_code=X`)).toBe('stale-while-revalidate')
    expect(get(`/api/method/${M}.get_web_branches`)).toBe('stale-while-revalidate')
  })

  it.each([
    'get_customer_order',
    'get_order_status',
    'get_payment_status',
    'get_ordering_context',
    'open_web_session',
    'create_payment_request',
  ])('never caches %s', (name) => {
    expect(get(`/api/method/${M}.${name}?session=a`)).toBe('network')
  })

  it('never caches member, auth or unknown API calls', () => {
    expect(get('/api/method/member_app.api.member.profile')).toBe('network')
    expect(get('/api/method/login')).toBe('network')
    expect(get('/api/v1/member/feedback')).toBe('network')
    expect(get('/api/resource/Item')).toBe('network')
    expect(get('/api/method/ury.ury.api.ury_order_kot_status.get_customer_order_status')).toBe('network')
  })

  it('never caches non-GET requests, even to menu methods', () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'post']) {
      expect(chooseStrategy({ url: `/api/method/${M}.get_customer_menu`, method }, O)).toBe('network')
    }
  })

  it('leaves navigations and cross-origin requests alone', () => {
    expect(get('/ury/order/table/1', 'navigate')).toBe('network')
    expect(get('https://fonts.googleapis.com/css2?family=Inter')).toBe('network')
    expect(get(`https://evil.test/api/method/${M}.get_customer_menu`)).toBe('network')
  })

  it('caches hashed image variants and hashed build assets', () => {
    expect(get('/files/_img/ab76a936ec231766/w480.webp')).toBe('stale-while-revalidate')
    expect(get('/assets/ury/order/assets/index-BkX9a1Zq.js')).toBe('cache-first')
    expect(get('/assets/ury/order/assets/vendor-C0ffee12.css')).toBe('cache-first')
  })

  it('does not cache unhashed files or originals', () => {
    expect(get('/files/menu-seekh_kebab.jpg')).toBe('network')
    expect(get('/private/files/_img/ab76a936ec231766/w480.webp')).toBe('network')
    expect(get('/assets/ury/order/ury-logo.svg')).toBe('network')
    expect(get('/ury/order/sw.js')).toBe('network')
  })
})

describe('cache names', () => {
  it('maps strategies to versioned buckets', () => {
    expect(cacheFor('cache-first', '/assets/ury/order/assets/a-12345678.js', O, 'v2')).toBe('ury-order-assets-v2')
    expect(cacheFor('stale-while-revalidate', '/files/_img/abcdef12/w320.webp', O, 'v2')).toBe('ury-order-img-v2')
    expect(cacheFor('stale-while-revalidate', `/api/method/${M}.get_customer_menu`, O, 'v2')).toBe('ury-order-menu-v2')
    expect(cacheFor('network', '/x', O, 'v2')).toBeNull()
  })

  it('marks other versions stale and leaves foreign caches', () => {
    expect(isStaleCache('ury-order-menu-v1', 'v2')).toBe(true)
    expect(isStaleCache('ury-order-menu-v2', 'v2')).toBe(false)
    expect(isStaleCache('ury-serve-v1', 'v2')).toBe(false)
  })
})

describe('isCacheable', () => {
  const res = (status: number, cc = '', type = 'basic') => ({
    ok: status >= 200 && status < 300,
    status,
    type,
    headers: { get: (n: string) => (n === 'Cache-Control' ? cc : null) },
  })
  it('stores only full successes', () => {
    expect(isCacheable(res(200))).toBe(true)
    expect(isCacheable(res(206))).toBe(false)
    expect(isCacheable(res(404))).toBe(false)
    expect(isCacheable(res(0, '', 'opaque'))).toBe(false)
  })
  it('honours no-store unless told not to (Frappe API responses)', () => {
    expect(isCacheable(res(200, 'no-store'))).toBe(false)
    expect(isCacheable(res(200, 'private, max-age=60'))).toBe(false)
    expect(isCacheable(res(200, 'no-store'), false)).toBe(true)
  })
})

describe('registration', () => {
  it('registers only in production on the canonical route', () => {
    expect(swAction({ enabled: true, prod: true, flag: undefined, path: '/ury/order/t/1', supported: true })).toBe('register')
    expect(swAction({ enabled: true, prod: false, flag: undefined, path: '/ury/order/t/1', supported: true })).toBe('none')
    expect(swAction({ enabled: true, prod: true, flag: undefined, path: '/order/t/1', supported: true })).toBe('none')
    expect(swAction({ enabled: true, prod: true, flag: undefined, path: '/ury/order', supported: false })).toBe('none')
  })

  it('kill switch unregisters instead', async () => {
    expect(swAction({ enabled: true, prod: true, flag: 'off', path: '/ury/order', supported: true })).toBe('unregister')
    const unregister = vi.fn().mockResolvedValue(true)
    const other = vi.fn()
    const sw = {
      register: vi.fn(),
      getRegistrations: vi.fn().mockResolvedValue([
        { scope: `${O}/ury/order/`, unregister },
        { scope: `${O}/ury/serve/`, unregister: other },
      ]),
    } as unknown as ServiceWorkerContainer
    await setupOrderServiceWorker({ enabled: true, prod: true, flag: 'off', path: '/ury/order', sw })
    expect(unregister).toHaveBeenCalled()
    expect(other).not.toHaveBeenCalled()
    expect(sw.register).not.toHaveBeenCalled()
  })

  it('is off unless enabled, and off removes a worker registered earlier', async () => {
    const unregister = vi.fn().mockResolvedValue(true)
    const sw = {
      register: vi.fn(),
      getRegistrations: vi.fn().mockResolvedValue([{ scope: `${O}/ury/order/`, unregister }]),
    } as unknown as ServiceWorkerContainer
    const env = { enabled: false, prod: true, flag: 'on', path: '/ury/order/t/1', sw }
    await expect(setupOrderServiceWorker(env)).resolves.toBe('unregister')
    expect(unregister).toHaveBeenCalledTimes(1)
    expect(sw.register).not.toHaveBeenCalled()
  })

  it('a failing register does not throw', async () => {
    const sw = { register: vi.fn().mockRejectedValue(new Error('x')) } as unknown as ServiceWorkerContainer
    await expect(setupOrderServiceWorker({ enabled: true, prod: true, flag: undefined, path: '/ury/order/', sw })).resolves.toBe('register')
  })
})
