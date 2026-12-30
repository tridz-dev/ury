import type { MemberSummary } from '../../lib/otpSession'
import type { VerifiedAccount } from './AccountGate'

interface Props {
  verified: VerifiedAccount
  member?: MemberSummary | null
  /** `voucher`: a one-tap voucher link; the voucher is applied at checkout. */
  view: 'points' | 'card' | 'voucher'
  voucher?: string | null
  onOrder: () => void
}

/**
 * Points, member card and voucher landing for a verified phone (one-tap WhatsApp links). Shows the loyalty summary the
 * server returned with the verification; the voucher itself is offered at checkout.
 */
function MemberCardScreen({ verified, member, view, voucher, onOrder }: Props) {
  const tier = member?.tier_label || member?.tier
  return (
    <section className="space-y-3 rounded-lg border p-4 text-sm" data-testid={`member-${view}`}>
      {member?.display_name && <p className="text-base font-semibold">{member.display_name}</p>}
      <p className="text-muted-foreground" dir="ltr">
        {verified.phone}
      </p>
      {tier && <p data-testid="member-tier">{tier}</p>}
      {member?.balance != null ? (
        <p className="text-2xl font-semibold" data-testid="member-balance">
          {Number(member.balance).toLocaleString()} points
        </p>
      ) : (
        <p className="text-muted-foreground">Your points show here once your membership is confirmed.</p>
      )}
      {view === 'voucher' && voucher && (
        <p className="rounded-md bg-muted p-2" data-testid="member-voucher-ref">
          Your voucher <span dir="ltr" className="font-mono">{voucher}</span> is ready. Add items and use it at checkout.
        </p>
      )}
      <button onClick={onOrder} className="w-full rounded-md bg-primary py-3 font-medium text-primary-foreground">
        Order now
      </button>
    </section>
  )
}

export default MemberCardScreen
