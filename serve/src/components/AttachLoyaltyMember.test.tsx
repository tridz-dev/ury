import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const post = vi.fn()
vi.mock('@ury/core', () => ({ call: { post: (...a: unknown[]) => post(...a) } }))

import AttachLoyaltyMember from './AttachLoyaltyMember'
import { tierLabel, type LoyaltyMemberInfo } from '../lib/loyalty-member-api'

function Harness({ onAttach }: { onAttach: (c: unknown) => void }) {
  const [cust, setCust] = useState<string | null>(null)
  const [member, setMember] = useState<LoyaltyMemberInfo | null>(null)
  return (
    <AttachLoyaltyMember
      currentCustomerId={cust}
      onAttach={(c) => {
        onAttach(c)
        setCust(c.id)
      }}
      attached={member}
      onAttached={setMember}
    />
  )
}

const setBoot = (v: unknown) => {
  ;(window as unknown as { frappe?: unknown }).frappe = v === undefined ? undefined : { boot: { ury_pos_loyalty: v } }
}

describe('AttachLoyaltyMember', () => {
  beforeEach(() => {
    post.mockReset()
    setBoot(true)
  })
  afterEach(() => setBoot(undefined))

  it('renders nothing when loyalty is not enabled', () => {
    setBoot(undefined)
    const { container } = render(<Harness onAttach={() => undefined} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('looks up the phone, shows name, tier and points dot, and attaches the customer', async () => {
    post.mockResolvedValue({
      message: { found: true, customer: 'CUST-1', name: 'Ada L', tier: 'gold', tier_name: 'Gold', has_points: true },
    })
    const onAttach = vi.fn()
    const user = userEvent.setup()
    render(<Harness onAttach={onAttach} />)
    await user.click(screen.getByTestId('loyalty-attach-open'))
    await user.type(screen.getByLabelText('Guest phone number'), '9876543210')
    await user.click(screen.getByRole('button', { name: 'Find' }))
    expect(post).toHaveBeenCalledWith('ury.loyalty.api.lookup', { phone: '9876543210' })
    expect(await screen.findByText('Ada L')).toBeInTheDocument()
    expect(screen.getByText('Gold')).toBeInTheDocument()
    expect(screen.getByText('Has points')).toBeInTheDocument()
    await user.click(screen.getByTestId('loyalty-attach-confirm'))
    expect(onAttach).toHaveBeenCalledWith({ id: 'CUST-1', name: 'Ada L', phone: '9876543210' })
    const chip = await screen.findByTestId('loyalty-attached')
    expect(chip).toHaveTextContent('Loyalty member')
    expect(chip).toHaveTextContent('Gold')
    // the customer card above owns Change; the loyalty line does not repeat the name or the button
    expect(chip).not.toHaveTextContent('Ada L')
    expect(chip.querySelector('button')).toBeNull()
  })

  it('uses the configured method root', async () => {
    setBoot({ method_root: 'my.app.loyalty' })
    post.mockResolvedValue({ message: { found: false } })
    const user = userEvent.setup()
    render(<Harness onAttach={() => undefined} />)
    await user.click(screen.getByTestId('loyalty-attach-open'))
    await user.type(screen.getByLabelText('Guest phone number'), '1')
    await user.click(screen.getByRole('button', { name: 'Find' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('my.app.loyalty.lookup', { phone: '1' }))
  })

  it('says not a member and does not attach', async () => {
    post.mockResolvedValue({ message: { found: false } })
    const onAttach = vi.fn()
    const user = userEvent.setup()
    render(<Harness onAttach={onAttach} />)
    await user.click(screen.getByTestId('loyalty-attach-open'))
    await user.type(screen.getByLabelText('Guest phone number'), '9000000000')
    await user.click(screen.getByRole('button', { name: 'Find' }))
    expect(await screen.findByTestId('loyalty-not-member')).toHaveTextContent(
      'Not a member. The cashier can add them at payment.'
    )
    expect(screen.queryByTestId('loyalty-attach-confirm')).toBeNull()
    expect(onAttach).not.toHaveBeenCalled()
  })

  it('shows a retry message on failure', async () => {
    post.mockRejectedValue(new Error('boom'))
    const user = userEvent.setup()
    render(<Harness onAttach={() => undefined} />)
    await user.click(screen.getByTestId('loyalty-attach-open'))
    await user.type(screen.getByLabelText('Guest phone number'), '9000000000')
    await user.click(screen.getByRole('button', { name: 'Find' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not check loyalty')
  })
})

it('says when lookups are rate limited', async () => {
  setBoot(true)
  post.mockResolvedValue({ message: { ok: false, error: { code: 'RATE_LIMITED', message: 'x' } } })
  const user = userEvent.setup()
  render(<Harness onAttach={() => undefined} />)
  await user.click(screen.getByTestId('loyalty-attach-open'))
  await user.type(screen.getByLabelText('Guest phone number'), '9000000000')
  await user.click(screen.getByRole('button', { name: 'Find' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Too many searches')
  setBoot(undefined)
})

describe('tierLabel', () => {
  it("uses the server's tier_name only, and nothing when the provider has no tiers", () => {
    expect(tierLabel({ tier_name: 'Platinum' })).toBe('Platinum')
    expect(tierLabel({ tier: 'URYSQ-SILVER', tier_name: ' ' } as LoyaltyMemberInfo)).toBeNull()
    expect(tierLabel({})).toBeNull()
    ;(window as unknown as { frappe?: unknown }).frappe = { boot: { ury_pos_loyalty: { capabilities: { tiers: false } } } }
    expect(tierLabel({ tier_name: 'Platinum' })).toBeNull()
    ;(window as unknown as { frappe?: unknown }).frappe = undefined
  })
})
