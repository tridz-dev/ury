import { useEffect, useState } from 'react'
import type { VerificationController } from '../../hooks/useOtpVerification'
import type { MemberSummary } from '../../lib/otpSession'
import { useI18n } from '../../i18n'

export function memberLine(
  member: MemberSummary | null | undefined,
  points: (balance: number) => string = (n) => `${n.toLocaleString()} points`,
): string | null {
  if (!member) return null
  const parts: string[] = []
  if (member.display_name) parts.push(member.display_name)
  const tier = member.tier_label || member.tier
  if (tier) parts.push(tier)
  if (member.balance != null) parts.push(points(Number(member.balance)))
  return parts.length > 0 ? parts.join(' · ') : null
}

interface Props {
  controller: VerificationController
  /** The phone as typed, normalised to E.164, or null while it is not a valid number. */
  phone: string | null
  /** `account` words the step for viewing orders and addresses instead of earning points. */
  purpose?: 'order' | 'account'
}

/**
 * Optional "Verify phone to earn points" step under the phone field. Logical
 * (start/end) spacing and wrapping rows keep it intact in RTL and at 375px.
 */
function PhoneVerification({ controller: c, phone, purpose = 'order' }: Props) {
  const { t, message, locale } = useI18n()
  const account = purpose === 'account'
  const [code, setCode] = useState('')
  const matches = !!phone && c.verified?.phone === phone

  // A different number invalidates a code that was sent for another one.
  useEffect(() => {
    if (c.status === 'code' || c.status === 'locked') c.reset()
    setCode('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone])

  if (!c.enabled) return null
  if (c.restoring) return <p className="text-sm text-muted-foreground" role="status" data-testid="otp-restoring">{t('account.restoring')}</p>

  if (matches && c.status === 'verified') {
    const line = memberLine(c.verified?.member, locale === 'en' ? undefined : (n) => t('orders.points', { n }))
    return (
      <div className="rounded-md border border-green-600/40 bg-green-600/10 p-3 text-sm" data-testid="otp-verified">
        <p className="font-medium">{t('otp.verified')}</p>
        {line && (
          <p className="mt-1 text-muted-foreground" data-testid="otp-member">
            {line}
          </p>
        )}
      </div>
    )
  }

  const busy = c.status === 'sending' || c.status === 'checking'
  const inCode = c.status === 'code' || c.status === 'checking'
  const buttonClass = 'rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-50'

  return (
    <div className="space-y-2 rounded-md border border-dashed p-3 text-sm" data-testid="otp-step">
      {!inCode && (
        <>
          <p className="text-muted-foreground">
            {account
              ? t('otp.introAccount')
              : c.required
                ? t('checkout.details.verify_error')
                : t('otp.introOrder')}
          </p>
          <button
            type="button"
            className={buttonClass}
            disabled={!phone || busy || c.secondsLeft > 0}
            onClick={() => phone && c.sendCode(phone)}
          >
            {c.status === 'sending'
              ? t('otp.sending')
              : c.secondsLeft > 0
                ? t('otp.retryIn', { n: c.secondsLeft })
                : c.status === 'locked'
                  ? t('otp.newCode')
                  : account
                    ? t('otp.sendMe')
                    : t('otp.verifyEarn')}
          </button>
          {!phone && <p className="text-xs text-muted-foreground">{t('otp.phoneFirst')}</p>}
        </>
      )}
      {inCode && phone && (
        <>
          <label htmlFor="otp-code" className="block font-medium">
            {t('otp.enterCode', { n: c.codeLength })}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="otp-code"
              dir="ltr"
              className="min-w-0 flex-1 rounded-md border bg-background px-3 py-3 text-start text-lg tracking-[0.4em]"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, c.codeLength))}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={c.codeLength}
              aria-invalid={!!c.error}
            />
            <button
              type="button"
              className={`${buttonClass} bg-primary text-primary-foreground`}
              disabled={busy || code.length !== c.codeLength}
              onClick={() => c.submitCode(phone, code)}
            >
              {c.status === 'checking' ? t('otp.checking') : t('kiosk.member.verify')}
            </button>
          </div>
          <button
            type="button"
            className="text-xs underline disabled:no-underline disabled:opacity-60"
            disabled={busy || c.secondsLeft > 0}
            onClick={() => {
              setCode('')
              c.sendCode(phone)
            }}
          >
            {c.secondsLeft > 0 ? t('otp.resendIn', { n: c.secondsLeft }) : t('otp.resend')}
          </button>
        </>
      )}
      {c.error && (
        <p role="alert" className="text-xs text-destructive" data-testid="otp-error">
          {message(c.error) ?? t('error.generic')}
        </p>
      )}
    </div>
  )
}

export default PhoneVerification
