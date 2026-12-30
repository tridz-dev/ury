import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ getCustomerOrderStatus: vi.fn(), getStatus: vi.fn() }))
vi.mock('../lib/api', () => api)

import { TRACKING_INTERVAL_MS, useOrderTracking } from './useOrderTracking'

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('useOrderTracking', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setHidden(false)
    api.getCustomerOrderStatus.mockReset()
    api.getStatus.mockReset()
    api.getCustomerOrderStatus.mockResolvedValue({ invoice: 'POS-1', stage: 'QUEUED', items: {} })
    api.getStatus.mockResolvedValue({ session_status: 'Active', invoice: 'POS-1' })
  })
  afterEach(() => vi.useRealTimers())

  it('fetches at once, then every 15 seconds, and advances the stage', async () => {
    const { result } = renderHook(() => useOrderTracking('S1', true))
    await flush()
    expect(api.getCustomerOrderStatus).toHaveBeenCalledTimes(1)
    expect(result.current.stage).toBe('received')
    expect(result.current.statusAt).toBe(Date.now())

    api.getCustomerOrderStatus.mockResolvedValue({ invoice: 'POS-1', stage: 'IN_PREPARATION', items: {} })
    await tick(TRACKING_INTERVAL_MS)
    expect(api.getCustomerOrderStatus).toHaveBeenCalledTimes(2)
    expect(result.current.stage).toBe('preparing')

    api.getCustomerOrderStatus.mockResolvedValue({ invoice: 'POS-1', stage: 'READY', items: {} })
    await tick(TRACKING_INTERVAL_MS)
    expect(result.current.stage).toBe('ready')
  })

  it('does nothing while disabled', async () => {
    renderHook(() => useOrderTracking('S1', false))
    await tick(TRACKING_INTERVAL_MS * 3)
    expect(api.getCustomerOrderStatus).not.toHaveBeenCalled()
  })

  it('stops polling once the order is paid', async () => {
    api.getStatus.mockResolvedValue({ session_status: 'Active', invoice: 'POS-1', billed: true, submitted: true })
    const { result } = renderHook(() => useOrderTracking('S1', true))
    await flush()
    expect(result.current.stage).toBe('paid')
    expect(result.current.polling).toBe(false)
    await tick(TRACKING_INTERVAL_MS * 3)
    expect(api.getCustomerOrderStatus).toHaveBeenCalledTimes(1)
  })

  it('pauses while the tab is hidden and refreshes once on return', async () => {
    renderHook(() => useOrderTracking('S1', true))
    await flush()
    setHidden(true)
    await tick(TRACKING_INTERVAL_MS * 4)
    expect(api.getCustomerOrderStatus).toHaveBeenCalledTimes(1)
    setHidden(false)
    await flush()
    expect(api.getCustomerOrderStatus).toHaveBeenCalledTimes(2)
  })

  it('does not start when mounted in a hidden tab', async () => {
    setHidden(true)
    renderHook(() => useOrderTracking('S1', true))
    await tick(TRACKING_INTERVAL_MS * 2)
    expect(api.getCustomerOrderStatus).not.toHaveBeenCalled()
  })

  it('keeps the last stage and reports a failed poll', async () => {
    const { result } = renderHook(() => useOrderTracking('S1', true))
    await flush()
    api.getCustomerOrderStatus.mockRejectedValue(new TypeError('Failed to fetch'))
    await tick(TRACKING_INTERVAL_MS)
    expect(result.current.stage).toBe('received')
    expect(result.current.error).toMatch(/Connection problem/)
    expect(result.current.polling).toBe(true)
  })

  it('stops when the session has expired', async () => {
    api.getCustomerOrderStatus.mockRejectedValue({ message: 'Session expired' })
    const { result } = renderHook(() => useOrderTracking('S1', true))
    await flush()
    expect(result.current.polling).toBe(false)
    await tick(TRACKING_INTERVAL_MS * 2)
    expect(api.getCustomerOrderStatus).toHaveBeenCalledTimes(1)
  })

  it('stops polling on unmount', async () => {
    const { unmount } = renderHook(() => useOrderTracking('S1', true))
    await flush()
    unmount()
    await tick(TRACKING_INTERVAL_MS * 2)
    expect(api.getCustomerOrderStatus).toHaveBeenCalledTimes(1)
  })
})
