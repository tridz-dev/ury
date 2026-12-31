import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const bootstrapDeviceMock = vi.fn()
const getMenuMock = vi.fn()
const getCurrentOrderMock = vi.fn()
const findSentOrderMock = vi.fn()
const getStoredContextMock = vi.fn()

vi.mock('../lib/api', () => ({
  getMenu: () => getMenuMock(),
  getCurrentOrder: () => getCurrentOrderMock(),
  findSentOrder: () => findSentOrderMock(),
  getStoredContext: () => getStoredContextMock(),
  bootstrapDevice: (...args: Parameters<typeof import('../lib/api').bootstrapDevice>) => bootstrapDeviceMock(...args),
}))

import { useDeviceBootstrap } from './useDeviceBootstrap'
import { clearPendingOrder, savePendingOrder } from '../lib/idempotency'
import type { OrderingContext } from '../lib/api'

const DEVICE_ID_KEY = 'ury_device_id'
const DEVICE_CREDENTIAL_KEY = 'ury_device_credential'

const buildContext = (overrides: Partial<OrderingContext> = {}): OrderingContext => ({
  session: 'SESSION-1',
  source: 'device',
  branch: 'Kozhikode',
  company: 'URY',
  table: 'T1',
  layout: 'Tablet',
  capabilities: {
    product_detail_enabled: true,
    show_item_images: true,
    show_item_descriptions: true,
    item_notes_enabled: true,
    request_bill_enabled: true,
    customer_payment_enabled: true,
    payment_link_enabled: true,
    pay_at_counter_enabled: true,
    add_to_running_table_enabled: true,
  },
  session_idle_timeout_minutes: 30,
  ...overrides,
})

describe('useDeviceBootstrap', () => {
  beforeEach(() => {
    localStorage.clear()
    bootstrapDeviceMock.mockReset()
    getMenuMock.mockReset().mockResolvedValue({ items: [] })
    getCurrentOrderMock.mockReset().mockResolvedValue({ invoice: null })
    findSentOrderMock.mockReset().mockResolvedValue({ received: null })
    getStoredContextMock.mockReset().mockReturnValue(null)
    clearPendingOrder('OLD')
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('does not treat the browser as a provisioned device when no credentials are stored', async () => {
    const { result } = renderHook(() => useDeviceBootstrap())

    await waitFor(() => expect(result.current.deviceLoading).toBe(false))

    expect(result.current.isDevice).toBe(false)
    expect(result.current.deviceContext).toBeNull()
    expect(result.current.deviceError).toBeNull()
    expect(bootstrapDeviceMock).not.toHaveBeenCalled()
  })

  it('starts as a phone page, without a crash, when the browser blocks storage', async () => {
    const blocked = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    })
    try {
      const { result } = renderHook(() => useDeviceBootstrap())
      await waitFor(() => expect(result.current.deviceLoading).toBe(false))
      expect(result.current.isDevice).toBe(false)
      expect(bootstrapDeviceMock).not.toHaveBeenCalled()
    } finally {
      blocked.mockRestore()
    }
  })

  it('does not bootstrap when only one of the two credential keys is present', async () => {
    localStorage.setItem(DEVICE_ID_KEY, 'device-1')
    // no credential stored

    const { result } = renderHook(() => useDeviceBootstrap())

    await waitFor(() => expect(result.current.deviceLoading).toBe(false))

    expect(result.current.isDevice).toBe(false)
    expect(bootstrapDeviceMock).not.toHaveBeenCalled()
  })

  it('bootstraps via the device-credential path when both keys are stored', async () => {
    localStorage.setItem(DEVICE_ID_KEY, 'device-1')
    localStorage.setItem(DEVICE_CREDENTIAL_KEY, 'cred-1')
    const context = buildContext()
    bootstrapDeviceMock.mockResolvedValue(context)

    const { result } = renderHook(() => useDeviceBootstrap())

    expect(result.current.isDevice).toBe(true)

    await waitFor(() => expect(result.current.deviceLoading).toBe(false))

    expect(bootstrapDeviceMock).toHaveBeenCalledWith('device-1', 'cred-1')
    expect(result.current.deviceContext).toEqual(context)
    expect(result.current.deviceError).toBeNull()
  })

  it('surfaces a friendly error message when bootstrapDevice rejects with an Error', async () => {
    localStorage.setItem(DEVICE_ID_KEY, 'device-1')
    localStorage.setItem(DEVICE_CREDENTIAL_KEY, 'cred-1')
    bootstrapDeviceMock.mockRejectedValue(new Error('device credential revoked'))

    const { result } = renderHook(() => useDeviceBootstrap())

    await waitFor(() => expect(result.current.deviceLoading).toBe(false))

    expect(result.current.isDevice).toBe(true)
    expect(result.current.deviceContext).toBeNull()
    expect(result.current.deviceError).toBe('device credential revoked')
  })

  it('shows the reason when the server refuses to open a session', async () => {
    localStorage.setItem(DEVICE_ID_KEY, 'device-1')
    localStorage.setItem(DEVICE_CREDENTIAL_KEY, 'cred-1')
    bootstrapDeviceMock.mockRejectedValue({
      httpStatus: 417,
      _server_messages: JSON.stringify([JSON.stringify({ message: 'Too many devices are ordering at this table. Please ask staff.' })]),
    })

    const { result } = renderHook(() => useDeviceBootstrap())

    await waitFor(() => expect(result.current.deviceLoading).toBe(false))
    expect(result.current.deviceError).toBe('Too many devices are ordering at this table. Please ask staff.')
  })

  it('falls back to a generic error message when bootstrapDevice rejects with a non-Error value', async () => {
    localStorage.setItem(DEVICE_ID_KEY, 'device-1')
    localStorage.setItem(DEVICE_CREDENTIAL_KEY, 'cred-1')
    bootstrapDeviceMock.mockRejectedValue('network down')

    const { result } = renderHook(() => useDeviceBootstrap())

    await waitFor(() => expect(result.current.deviceLoading).toBe(false))

    expect(result.current.deviceError).toBe('Unable to bootstrap this device.')
  })

  it.each([
    ['Table Tablet', true, 'OLD'],
    ['Table Tablet', false, 'NEW'],
    ['Kiosk', true, 'NEW'],
  ])('after a reload a %s with an unanswered order: %s uses session %s', async (source, unanswered, session) => {
    localStorage.setItem(DEVICE_ID_KEY, 'D1')
    localStorage.setItem(DEVICE_CREDENTIAL_KEY, 'C1')
    getStoredContextMock.mockReturnValue(buildContext({ session: 'OLD', source }))
    bootstrapDeviceMock.mockResolvedValue(buildContext({ session: 'NEW', source }))
    if (unanswered) savePendingOrder('OLD', [{ item: 'TEA', qty: 1 }])
    const { result } = renderHook(() => useDeviceBootstrap())
    await waitFor(() => expect(result.current.deviceLoading).toBe(false))
    expect(result.current.deviceContext?.session).toBe(session)
  })

  it.each([
    ['Table Tablet', 'OLD'],
    ['Kiosk', 'NEW'],
  ])('after a reload a %s with an order placed uses session %s', async (source, session) => {
    localStorage.setItem(DEVICE_ID_KEY, 'D1')
    localStorage.setItem(DEVICE_CREDENTIAL_KEY, 'C1')
    getStoredContextMock.mockReturnValue(buildContext({ session: 'OLD', source }))
    bootstrapDeviceMock.mockResolvedValue(buildContext({ session: 'NEW', source }))
    getCurrentOrderMock.mockResolvedValue({ invoice: 'INV-1' })
    const { result } = renderHook(() => useDeviceBootstrap())
    await waitFor(() => expect(result.current.deviceLoading).toBe(false))
    expect(result.current.deviceContext?.session).toBe(session)
  })

  it('a reloaded kiosk shows the order that arrived, and asks before it opens a session', async () => {
    localStorage.setItem(DEVICE_ID_KEY, 'D1')
    localStorage.setItem(DEVICE_CREDENTIAL_KEY, 'C1')
    getStoredContextMock.mockReturnValue(buildContext({ session: 'OLD', source: 'Kiosk' }))
    savePendingOrder('OLD', [{ item: 'TEA', qty: 1 }])
    findSentOrderMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const offline = renderHook(() => useDeviceBootstrap())
    await waitFor(() => expect(offline.result.current.deviceError).toBeTruthy())
    expect(bootstrapDeviceMock).not.toHaveBeenCalled()
    offline.unmount()

    findSentOrderMock.mockResolvedValue({ invoice: 'INV-1', received: 'same' })
    const { result } = renderHook(() => useDeviceBootstrap())
    await waitFor(() => expect(result.current.deviceLoading).toBe(false))
    expect(result.current.deviceContext?.session).toBe('OLD')
    expect(result.current.resumed).toBe(true)
    expect(bootstrapDeviceMock).not.toHaveBeenCalled()
  })

  it('opens a new session when the unanswered one has ended', async () => {
    localStorage.setItem(DEVICE_ID_KEY, 'D1')
    localStorage.setItem(DEVICE_CREDENTIAL_KEY, 'C1')
    getStoredContextMock.mockReturnValue(buildContext({ session: 'OLD', source: 'Table Tablet' }))
    bootstrapDeviceMock.mockResolvedValue(buildContext({ session: 'NEW' }))
    getMenuMock.mockRejectedValue(Object.assign(new Error('Ordering session expired.'), { httpStatus: 403 }))
    savePendingOrder('OLD', [{ item: 'TEA', qty: 1 }])
    const { result } = renderHook(() => useDeviceBootstrap())
    await waitFor(() => expect(result.current.deviceLoading).toBe(false))
    expect(result.current.deviceContext?.session).toBe('NEW')
  })
})
