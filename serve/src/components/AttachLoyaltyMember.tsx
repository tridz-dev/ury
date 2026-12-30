import { useState } from 'react'
import { Loader2, Star } from 'lucide-react'
import { Button, Input, cn } from '@ury/ui'
import {
  loyaltyConfig,
  lookupLoyaltyMember,
  tierLabel,
  LoyaltyLookupError,
  type LoyaltyMemberInfo,
} from '../lib/loyalty-member-api'

export interface AttachedCustomer {
  id: string
  name: string
  phone: string
}

interface Props {
  /** Customer currently on the order; the attached chip hides itself once this differs. */
  currentCustomerId?: string | null
  onAttach: (customer: AttachedCustomer) => void
  /** Last member attached on this order. Held by the parent so it survives the menu/cart switch. */
  attached: LoyaltyMemberInfo | null
  onAttached: (member: LoyaltyMemberInfo | null) => void
  disabled?: boolean
}

type Found = LoyaltyMemberInfo & { found: true; customer: string }

function isUsable(m: LoyaltyMemberInfo): m is Found {
  return m.found && !!m.customer
}

function PointsDot({ on }: { on: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-gray-600" data-testid="loyalty-points-dot">
      <span className={cn('h-2 w-2 rounded-full', on ? 'bg-emerald-500' : 'bg-gray-300')} aria-hidden />
      {on ? 'Has points' : 'No points yet'}
    </span>
  )
}

/** Captain-side "Attach loyalty member": phone -> lookup -> sets the order's Customer. No balances. */
export default function AttachLoyaltyMember({ currentCustomerId, onAttach, attached, onAttached, disabled }: Props) {
  const [open, setOpen] = useState(false)
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<LoyaltyMemberInfo | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (!loyaltyConfig()) return null

  const showAttached = attached && attached.customer && attached.customer === currentCustomerId && !open

  const reset = () => {
    setOpen(false)
    setPhone('')
    setResult(null)
    setError(null)
  }

  const find = async () => {
    if (busy || !phone.trim()) return
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      setResult(await lookupLoyaltyMember(phone.trim()))
    } catch (err) {
      setError(
        err instanceof LoyaltyLookupError && err.kind === 'invalid_phone'
          ? 'Enter a valid phone number.'
          : 'Could not check loyalty. Try again.'
      )
    } finally {
      setBusy(false)
    }
  }

  const attach = (m: Found) => {
    onAttach({ id: m.customer, name: m.name || m.customer, phone: phone.trim() })
    onAttached(m)
    reset()
  }

  if (showAttached) {
    const tier = tierLabel(attached)
    return (
      <div
        className="flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5"
        data-testid="loyalty-attached"
      >
        <div className="flex min-w-0 flex-col">
          <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-900">
            <Star className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="truncate">Loyalty: {attached.name || attached.customer}</span>
            {tier && (
              <span className="shrink-0 rounded-full bg-white px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                {tier}
              </span>
            )}
          </span>
          <PointsDot on={!!attached.has_points} />
        </div>
        <Button size="sm" variant="outline" className="h-9 shrink-0" onClick={() => setOpen(true)} disabled={disabled}>
          Change
        </Button>
      </div>
    )
  }

  if (!open) {
    return (
      <Button
        variant="outline"
        className="h-11 w-full justify-center gap-2 border-dashed"
        onClick={() => setOpen(true)}
        disabled={disabled}
        data-testid="loyalty-attach-open"
      >
        <Star className="h-4 w-4" aria-hidden />
        Attach loyalty member
      </Button>
    )
  }

  const member = result && isUsable(result) ? result : null
  const tier = member ? tierLabel(member) : null

  return (
    <div className="space-y-2 rounded-md border border-border bg-white p-2.5" data-testid="loyalty-attach-panel">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void find()
        }}
      >
        <Input
          type="tel"
          inputMode="tel"
          autoComplete="off"
          autoFocus
          value={phone}
          onChange={(e) => {
            setPhone(e.target.value)
            setResult(null)
            setError(null)
          }}
          placeholder="Guest phone number"
          aria-label="Guest phone number"
          size="lg"
          className="min-w-0 flex-1"
        />
        <Button type="submit" className="h-12 shrink-0 px-5" disabled={busy || !phone.trim()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Checking" /> : 'Find'}
        </Button>
      </form>

      {error && (
        <p className="text-xs text-red-600" role="alert">
          {error}
        </p>
      )}

      {result && !member && (
        <p className="text-xs text-gray-600" data-testid="loyalty-not-member">
          Not a member — cashier can enrol at payment
        </p>
      )}

      {member && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-gray-50 px-2.5 py-2" data-testid="loyalty-found">
          <div className="flex min-w-0 flex-col">
            <span className="flex items-center gap-1.5 text-sm font-medium text-gray-900">
              <span className="truncate">{member.name || member.customer}</span>
              {tier && (
                <span className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                  {tier}
                </span>
              )}
            </span>
            <PointsDot on={!!member.has_points} />
          </div>
          <Button className="h-10 shrink-0" onClick={() => attach(member)} data-testid="loyalty-attach-confirm">
            Attach
          </Button>
        </div>
      )}

      <div className="flex justify-end">
        <Button type="button" variant="ghost" size="sm" className="h-9 text-gray-500" onClick={reset}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
