import { useState } from 'react'
import { Loader2, Star } from 'lucide-react'
import { Button, Input, cn } from '@ury/ui'
import { t } from '../i18n'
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
    <span
      className={cn(
        'inline-flex w-fit items-center gap-1.5 rounded-full px-2 py-0.5 text-13 font-semibold',
        on ? 'bg-success-tint text-success' : 'bg-muted text-foreground'
      )}
      data-testid="loyalty-points-dot"
    >
      <span className={cn('h-2 w-2 rounded-full', on ? 'bg-success' : 'bg-muted-foreground')} aria-hidden />
      {on ? t('serve.has_points') : t('serve.no_points')}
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
          ? t('serve.invalid_phone')
          : err instanceof LoyaltyLookupError && err.kind === 'rate_limited'
            ? t('serve.loyalty_rate_limited')
            : t('serve.loyalty_failed')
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
    // A status line only: the customer card above already names the guest and has its own Change.
    // Changing the customer there hides this line and brings the button back.
    const tier = tierLabel(attached)
    return (
      <div
        className="flex flex-wrap items-center gap-2 py-1"
        data-testid="loyalty-attached"
        role="status"
      >
        <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <Star className="h-4 w-4 shrink-0" aria-hidden />
          {t('serve.loyalty_member')}
        </span>
        {tier && (
          <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-13 font-semibold text-foreground">{tier}</span>
        )}
        <PointsDot on={!!attached.has_points} />
      </div>
    )
  }

  if (!open) {
    return (
      <Button
        variant="outline"
        size="touch"
        className="w-full gap-2"
        onClick={() => setOpen(true)}
        disabled={disabled}
        data-testid="loyalty-attach-open"
      >
        <Star className="h-4 w-4" aria-hidden />
        {t('serve.attach_loyalty')}
      </Button>
    )
  }

  const member = result && isUsable(result) ? result : null
  const tier = member ? tierLabel(member) : null

  return (
    <div className="space-y-2 rounded-md border border-border bg-card p-3" data-testid="loyalty-attach-panel">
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
          dir="ltr"
          placeholder={t('serve.guest_phone')}
          aria-label={t('serve.guest_phone')}
          size="lg"
          className="min-w-0 flex-1"
        />
        <Button type="submit" className="h-12 shrink-0 px-5" disabled={busy || !phone.trim()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-label={t('serve.checking')} /> : t('serve.find')}
        </Button>
      </form>

      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      {result && !member && (
        <p className="text-sm text-muted-foreground" data-testid="loyalty-not-member">
          {t('serve.not_member')}
        </p>
      )}

      {member && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-muted px-3 py-2" data-testid="loyalty-found">
          <div className="flex min-w-0 flex-col">
            <span className="flex items-center gap-1.5 text-base font-medium text-foreground">
              <span className="truncate">{member.name || member.customer}</span>
              {tier && (
                <span className="shrink-0 rounded-full bg-card px-2 py-0.5 text-13 font-semibold text-foreground">
                  {tier}
                </span>
              )}
            </span>
            <PointsDot on={!!member.has_points} />
          </div>
          <Button size="touch" className="shrink-0" onClick={() => attach(member)} data-testid="loyalty-attach-confirm">
            {t('serve.attach')}
          </Button>
        </div>
      )}

      <div className="flex justify-end">
        <Button type="button" variant="ghost" size="touch" onClick={reset}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  )
}
