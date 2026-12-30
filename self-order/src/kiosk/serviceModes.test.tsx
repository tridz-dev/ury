import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { KioskFlow } from './KioskFlow'
import { KioskNumberScreen } from './KioskNumberScreen'
import { kioskChoices, kioskModeFields } from './serviceModes'

const api = { requestOtp: vi.fn(), identify: vi.fn() }
const start = () => screen.getByRole('button', { name: 'Tap to start your order' })

describe('kiosk service modes', () => {
  it('offers COUNTER and PICKUP only, gated by modes.list', () => {
    expect(kioskChoices()).toEqual(['COUNTER', 'PICKUP'])
    expect(
      kioskChoices([
        { code: 'TABLE', enabled: true },
        { code: 'COUNTER', enabled: false },
        { code: 'PICKUP', enabled: true },
        { code: 'DELIVERY', enabled: true },
      ]),
    ).toEqual(['PICKUP'])
  })

  it('maps Eat here / Take away to mode fields', () => {
    expect(kioskModeFields('COUNTER', '7')).toEqual({ table_tent: '7' })
    expect(kioskModeFields('COUNTER', null)).toEqual({})
    expect(kioskModeFields('PICKUP', '7')).toEqual({ location: 'IN_STORE', timing: 'ASAP' })
  })

  it('skips the type step when only PICKUP is enabled', async () => {
    const onStart = vi.fn()
    const user = userEvent.setup()
    render(<KioskFlow api={api} onStart={onStart} modes={[{ code: 'PICKUP', enabled: true }]} />)
    await user.click(start())
    expect(screen.queryByRole('button', { name: 'Eat here' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue without' }))
    expect(onStart).toHaveBeenCalledWith({
      service_mode: 'PICKUP',
      mode_fields: { location: 'IN_STORE', timing: 'ASAP' },
      member: null,
    })
  })

  it('skips the type step to the tent when only COUNTER is enabled', async () => {
    const user = userEvent.setup()
    render(<KioskFlow api={api} onStart={vi.fn()} modes={[{ code: 'COUNTER', enabled: true }]} />)
    await user.click(start())
    expect(screen.getByRole('heading', { name: 'Table tent number' })).toBeInTheDocument()
  })

  it('shows no start button when no kiosk mode is enabled', () => {
    render(<KioskFlow api={api} onStart={vi.fn()} modes={[{ code: 'TABLE', enabled: true }]} />)
    expect(screen.queryByRole('button', { name: 'Tap to start your order' })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('not available')
  })

  it('requires a tent when the venue has runner service', async () => {
    const onStart = vi.fn()
    const user = userEvent.setup()
    render(<KioskFlow api={api} onStart={onStart} tentRequired />)
    await user.click(start())
    await user.click(screen.getByRole('button', { name: 'Eat here' }))
    expect(screen.queryByRole('button', { name: 'No tent, I will collect at the counter' })).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Tent number'), '3')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(screen.getByRole('button', { name: 'Continue without' }))
    expect(onStart).toHaveBeenCalledWith({ service_mode: 'COUNTER', mode_fields: { table_tent: '3' }, member: null })
  })
})

describe('KioskNumberScreen', () => {
  it('shows number, collection code and tent for COUNTER', () => {
    render(<KioskNumberScreen orderNo="K12" collectionCode="4821" serviceMode="COUNTER" tableTent="14" onDone={vi.fn()} />)
    expect(screen.getByTestId('kiosk-order-no')).toHaveTextContent('K12')
    expect(screen.getByText('4821')).toBeInTheDocument()
    expect(screen.getByText('Table tent 14')).toBeInTheDocument()
    expect(screen.getByText('We will bring your order to your table')).toBeInTheDocument()
  })

  it('PICKUP in Arabic, RTL, no code, returns after the timeout', () => {
    vi.useFakeTimers()
    const onDone = vi.fn()
    render(<KioskNumberScreen orderNo="K13" serviceMode="PICKUP" locale="ar" onDone={onDone} returnAfterMs={1000} />)
    expect(screen.getByRole('heading', { name: 'رقم طلبك' }).closest('section')).toHaveAttribute('dir', 'rtl')
    expect(screen.queryByText('رمز الاستلام', { exact: false })).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1000))
    expect(onDone).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})
