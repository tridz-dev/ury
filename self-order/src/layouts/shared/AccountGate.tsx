import { useState, type ReactNode } from 'react'
import type { VerificationController } from '../../hooks/useOtpVerification'
import { loadCustomerDetails } from '../../lib/cartStorage'
import { toE164 } from '../../lib/phone'
import PhoneVerification from './PhoneVerification'

export interface VerifiedAccount {
  phone: string
  token: string
}

interface Props {
  title: string
  onBack: () => void
  verification: VerificationController
  defaultDialCode?: string
  children: (verified: VerifiedAccount) => ReactNode
}

/**
 * Frame for the account screens (mobile first, logical spacing so it holds in
 * RTL). Shows the screen only while the phone is verified; with no token or an
 * expired one it asks for a phone and a code instead.
 */
function AccountGate({ title, onBack, verification, defaultDialCode, children }: Props) {
  const [phone, setPhone] = useState(() => loadCustomerDetails().phone ?? '')
  const v = verification.verified
  const token = v ? verification.tokenFor(v.phone) : null
  const ready = v && token && verification.status === 'verified' ? { phone: v.phone, token } : null

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-20 flex items-center gap-2 border-b bg-background/95 px-4 py-3 backdrop-blur">
        <button onClick={onBack} className="rounded-md border px-3 py-2 text-sm font-medium" aria-label="Back">
          <span aria-hidden="true" className="inline-block rtl:rotate-180">
            ←
          </span>{' '}
          Back
        </button>
        <h1 className="min-w-0 flex-1 truncate text-center text-lg font-semibold">{title}</h1>
        <span className="w-[76px]" aria-hidden="true" />
      </header>
      <main className="mx-4 mt-4 pb-10">
        {ready ? (
          children(ready)
        ) : verification.restoring ? (
          <p className="p-4 text-center text-sm text-muted-foreground" role="status" data-testid="account-restoring">
            Signing you in…
          </p>
        ) : (
          <section className="space-y-3 rounded-lg border p-3" data-testid="account-verify">
            <h2 className="text-sm font-medium">Verify your phone</h2>
            <p className="text-sm text-muted-foreground">
              We send a code to your phone so only you can see your orders and saved addresses.
            </p>
            <div>
              <label htmlFor="acct-phone" className="mb-1 block text-sm font-medium">
                Phone
              </label>
              <input
                id="acct-phone"
                className="w-full rounded-md border bg-background px-3 py-3 text-base"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder={`+${defaultDialCode || '966'} 55 123 4567`}
              />
            </div>
            <PhoneVerification controller={verification} phone={toE164(phone, defaultDialCode)} purpose="account" />
          </section>
        )}
      </main>
    </div>
  )
}

export default AccountGate
