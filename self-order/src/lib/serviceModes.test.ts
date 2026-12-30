import { describe, expect, it, vi } from 'vitest'

const get = vi.fn()
const post = vi.fn()
vi.mock('@ury/core', () => ({ call: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }))

import { getServiceModes, modeRows, portalModeFor, setSessionServiceMode } from './serviceModes'

describe('serviceModes api', () => {
  it('reads modes by session and binds a mode with JSON fields', async () => {
    get.mockResolvedValue({ message: { groups: [], context_filtered: true } })
    await getServiceModes({ session: 'S1' })
    expect(get).toHaveBeenCalledWith('ury.ury.api.service_mode_registry.get_service_modes', { session: 'S1' })

    post.mockResolvedValue({ message: { order_type: 'Take Away', service_mode: 'PICKUP' } })
    const out = await setSessionServiceMode('S1', 'PICKUP', { location: 'IN_STORE' })
    expect(out.service_mode).toBe('PICKUP')
    expect(post).toHaveBeenCalledWith('ury.ury.api.self_ordering_modes.set_session_service_mode', {
      session: 'S1',
      service_mode: 'PICKUP',
      mode_fields: '{"location":"IN_STORE"}',
    })
  })

  it('maps registry entries to portal modes and kiosk rows', () => {
    expect(portalModeFor({ code: 'DELIVERY', group: 'TAKEAWAY' } as never)).toBe('delivery')
    expect(portalModeFor({ code: 'PICKUP', group: 'TAKEAWAY' } as never)).toBe('takeaway')
    expect(portalModeFor({ code: 'TABLE', group: 'DINING' } as never)).toBeNull()
    expect(modeRows({ context_filtered: false, groups: [{ code: 'DINING', label_key: '', modes: [{ code: 'COUNTER', available: false } as never] }] })).toEqual([
      { code: 'COUNTER', enabled: false },
    ])
  })
})
