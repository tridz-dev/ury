import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KioskFlow } from './KioskFlow'
import type { KioskMemberApi } from './memberCode'

const aisha = { member_ref: 'HM-00012', tier: 'Gold', display_name: 'Aisha K.' }

function makeApi(overrides: Partial<KioskMemberApi> = {}): KioskMemberApi {
  return {
    requestOtp: vi.fn().mockResolvedValue(undefined),
    identify: vi.fn().mockResolvedValue(aisha),
    qr: { card: 'acme:card:', phone: 'acme:phone:' },
    ...overrides,
  }
}

function setup({ api = makeApi(), ...props }: { api?: KioskMemberApi } & Partial<Omit<Parameters<typeof KioskFlow>[0], 'api'>> = {}) {
  const onStart = vi.fn()
  const onReset = vi.fn()
  const user = userEvent.setup()
  render(<KioskFlow api={api} onStart={onStart} onReset={onReset} {...props} />)
  return { api, onStart, onReset, user }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('KioskFlow', () => {
  it('eat here with a tent, member skipped -> COUNTER + table_tent', async () => {
    const { user, onStart } = setup()
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Eat here' }))
    await user.type(screen.getByLabelText('Tent number'), '14')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(screen.getByRole('button', { name: 'Continue without' }))
    expect(onStart).toHaveBeenCalledWith({ service_mode: 'COUNTER', mode_fields: { table_tent: '14' }, member: null })
  })

  it('rejects an invalid tent and allows skipping it', async () => {
    const { user, onStart } = setup()
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Eat here' }))
    await user.type(screen.getByLabelText('Tent number'), '0')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a number from 1 to 999')
    expect(screen.getByLabelText('Tent number')).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'No tent, I will collect at the counter' }))
    await user.click(screen.getByRole('button', { name: 'Continue without' }))
    expect(onStart).toHaveBeenCalledWith({ service_mode: 'COUNTER', mode_fields: {}, member: null })
  })

  it('take away skips the tent step -> PICKUP IN_STORE', async () => {
    const { user, onStart } = setup()
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Take away' }))
    expect(screen.getByRole('heading', { name: 'Are you a member?' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue without' }))
    expect(onStart).toHaveBeenCalledWith({ service_mode: 'PICKUP', mode_fields: { location: 'IN_STORE', timing: 'ASAP' }, member: null })
  })

  it('identifies a member by phone and OTP', async () => {
    const { user, onStart, api } = setup()
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Take away' }))
    await user.click(screen.getByRole('button', { name: 'Use my phone number' }))
    await user.type(screen.getByLabelText('Mobile number'), '050 123 4567')
    await user.click(screen.getByRole('button', { name: 'Send code' }))
    expect(api.requestOtp).toHaveBeenCalledWith('+971501234567')
    await user.type(screen.getByLabelText('Code sent to +971501234567'), '123456')
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(api.identify).toHaveBeenCalledWith({ phone: '+971501234567', otp: '123456' })
    expect(await screen.findByRole('heading', { name: 'Hello Aisha K.' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onStart).toHaveBeenCalledWith({ service_mode: 'PICKUP', mode_fields: { location: 'IN_STORE', timing: 'ASAP' }, member: aisha })
  })

  it('without a member lookup, starts the order with no member step', async () => {
    const onStart = vi.fn()
    const user = userEvent.setup()
    render(<KioskFlow api={null} onStart={onStart} />)
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Eat here' }))
    await user.type(screen.getByLabelText('Tent number'), '14')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onStart).toHaveBeenCalledWith({ service_mode: 'COUNTER', mode_fields: { table_tent: '14' }, member: null })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(screen.getByRole('button', { name: 'Take away' }))
    expect(onStart).toHaveBeenLastCalledWith({ service_mode: 'PICKUP', mode_fields: { location: 'IN_STORE', timing: 'ASAP' }, member: null })
    expect(screen.queryByRole('heading', { name: 'Are you a member?' })).not.toBeInTheDocument()
  })

  it('offers only the lookups the app provides', async () => {
    const { user } = setup({ api: { identify: vi.fn(), qr: { card: 'acme:card:' } } })
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Take away' }))
    expect(screen.getByRole('button', { name: 'Scan My phone QR' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Use my phone number' })).not.toBeInTheDocument()
  })

  it('rejects an invalid phone without calling the API', async () => {
    const { user, api } = setup()
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Take away' }))
    await user.click(screen.getByRole('button', { name: 'Use my phone number' }))
    await user.type(screen.getByLabelText('Mobile number'), '12')
    await user.click(screen.getByRole('button', { name: 'Send code' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid mobile number')
    expect(api.requestOtp).not.toHaveBeenCalled()
  })

  it('identifies with a scanned My phone QR', async () => {
    const { user, api } = setup()
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Take away' }))
    await user.click(screen.getByRole('button', { name: 'Scan My phone QR' }))
    await user.type(screen.getByLabelText('Scanned code'), 'acme:phone:tok_abcdefgh{Enter}')
    expect(api.identify).toHaveBeenCalledWith({ phone_token: 'tok_abcdefgh' })
    expect(await screen.findByRole('heading', { name: 'Hello Aisha K.' })).toBeInTheDocument()
  })

  it('rejects a foreign QR and reports a rate limit', async () => {
    const api = makeApi({ identify: vi.fn().mockRejectedValue({ code: 'RATE_LIMITED' }) })
    const { user } = setup({ api })
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    await user.click(screen.getByRole('button', { name: 'Take away' }))
    await user.click(screen.getByRole('button', { name: 'Scan My phone QR' }))
    await user.type(screen.getByLabelText('Scanned code'), 'https://example.com{Enter}')
    expect(screen.getByRole('alert')).toHaveTextContent('This QR is not a member code')
    expect(api.identify).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText('Scanned code'), 'acme:card:ct_abcdefgh{Enter}')
    expect(await screen.findByText('Too many tries. Please continue without.')).toBeInTheDocument()
  })

  it('resets to welcome after the idle timeout', () => {
    vi.useFakeTimers()
    const onReset = vi.fn()
    render(<KioskFlow api={makeApi()} onStart={vi.fn()} onReset={onReset} idleTimeoutMs={1000} />)
    fireEvent.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    fireEvent.click(screen.getByRole('button', { name: 'Eat here' }))
    expect(screen.getByRole('heading', { name: 'Table tent number' })).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1001)
    })
    expect(onReset).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument()
  })

  it('switches to Arabic with RTL direction', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'العربية' }))
    const heading = screen.getByRole('heading', { name: 'أهلاً بك' })
    expect(heading.closest('[dir]')).toHaveAttribute('dir', 'rtl')
    expect(heading.closest('[lang]')).toHaveAttribute('lang', 'ar')
  })

  it('moves focus to the step heading', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Tap to start your order' }))
    expect(screen.getByRole('heading', { name: 'Where will you eat?' })).toHaveFocus()
  })
})
