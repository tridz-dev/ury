import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AccountGate from './AccountGate'
import type { VerificationController } from '../../hooks/useOtpVerification'

function controller(over: Partial<VerificationController> = {}): VerificationController {
  return {
    enabled: true, required: false, codeLength: 6, status: 'idle', error: null, secondsLeft: 0,
    verified: null, tokenFor: () => null, sendCode: vi.fn(), submitCode: vi.fn(), reset: vi.fn(), expire: vi.fn(),
    ...over,
  }
}

describe('AccountGate', () => {
  beforeEach(() => localStorage.clear())

  it('prompts to verify when there is no token and shows no content', async () => {
    const c = controller()
    const user = userEvent.setup()
    render(
      <AccountGate title="My orders" onBack={vi.fn()} verification={c} defaultDialCode="971">
        {() => <p>SECRET LIST</p>}
      </AccountGate>,
    )
    expect(screen.getByTestId('account-verify')).toBeInTheDocument()
    expect(screen.queryByText('SECRET LIST')).toBeNull()
    await user.type(screen.getByLabelText('Phone'), '0550000001')
    await user.click(screen.getByRole('button', { name: 'Send me a code' }))
    expect(c.sendCode).toHaveBeenCalledWith('+971550000001')
  })

  it('prefills the phone typed at checkout', () => {
    localStorage.setItem('ury_order_customer', JSON.stringify({ phone: '+971550000009' }))
    render(
      <AccountGate title="t" onBack={vi.fn()} verification={controller()} defaultDialCode="971">
        {() => null}
      </AccountGate>,
    )
    expect(screen.getByLabelText('Phone')).toHaveValue('+971550000009')
  })

  it('shows the expiry message after a refused token', () => {
    render(
      <AccountGate
        title="t" onBack={vi.fn()} defaultDialCode="971"
        verification={controller({ status: 'expired', error: 'Your phone verification has expired. Please verify again.' })}
      >
        {() => null}
      </AccountGate>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('has expired')
  })

  it('renders the screen with the verified phone and token', () => {
    const c = controller({ status: 'verified', verified: { phone: '+971550000001' }, tokenFor: () => 'TOK' })
    render(
      <AccountGate title="My orders" onBack={vi.fn()} verification={c}>
        {(v) => <p>{`${v.phone}|${v.token}`}</p>}
      </AccountGate>,
    )
    expect(screen.getByText('+971550000001|TOK')).toBeInTheDocument()
    expect(screen.queryByTestId('account-verify')).toBeNull()
    expect(screen.getByRole('heading', { name: 'My orders' })).toBeInTheDocument()
  })

  it('goes back', async () => {
    const onBack = vi.fn()
    render(
      <AccountGate title="t" onBack={onBack} verification={controller()}>
        {() => null}
      </AccountGate>,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back' }))
    expect(onBack).toHaveBeenCalled()
  })
})
