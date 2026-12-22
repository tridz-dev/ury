import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { I18nProvider, useI18n, type Locale, type MessageKey } from '../i18n'
import { useIdleReset } from '../hooks/useIdleReset'
import {
  normalisePhone,
  parseMemberQr,
  parseTent,
  type IdentifiedMember,
  type IdentifyRequest,
  type KioskMemberApi,
} from './memberCode'

export type KioskServiceMode = 'COUNTER' | 'PICKUP'

/** What the kiosk hands to the ordering context (`context.open {by: device}`). */
export interface KioskStart {
  service_mode: KioskServiceMode
  mode_fields: { table_tent?: string; location?: 'IN_STORE' }
  member: IdentifiedMember | null
}

type Step = 'welcome' | 'type' | 'tent' | 'member'
type MemberMode = 'choose' | 'phone' | 'otp' | 'qr'

export interface KioskFlowProps {
  api: KioskMemberApi
  onStart: (start: KioskStart) => void
  /** Called when idle reset fires so the host can clear cart/session. */
  onReset?: () => void
  idleTimeoutMs?: number
  initialLocale?: Locale
}

export function KioskFlow({ initialLocale = 'en', ...props }: KioskFlowProps) {
  const [locale, setLocale] = useState<Locale>(initialLocale)
  return (
    <I18nProvider locale={locale}>
      <KioskSteps {...props} locale={locale} onToggleLocale={() => setLocale(locale === 'en' ? 'ar' : 'en')} />
    </I18nProvider>
  )
}

function KioskSteps({
  api,
  onStart,
  onReset,
  idleTimeoutMs = 90000,
  locale,
  onToggleLocale,
}: Omit<KioskFlowProps, 'initialLocale'> & { locale: Locale; onToggleLocale: () => void }) {
  const { t, dir } = useI18n()
  const [step, setStep] = useState<Step>('welcome')
  const [mode, setMode] = useState<KioskServiceMode | null>(null)
  const [tent, setTent] = useState<string | null>(null)

  function reset() {
    setStep('welcome')
    setMode(null)
    setTent(null)
    onReset?.()
  }

  useIdleReset(() => {
    if (step !== 'welcome') reset()
  }, idleTimeoutMs)

  function finish(member: IdentifiedMember | null) {
    if (!mode) return
    const mode_fields: KioskStart['mode_fields'] =
      mode === 'COUNTER' ? (tent ? { table_tent: tent } : {}) : { location: 'IN_STORE' }
    onStart({ service_mode: mode, mode_fields, member })
  }

  return (
    <div dir={dir} lang={locale} className="min-h-screen flex flex-col items-center justify-center gap-6 p-6 text-center">
      <button type="button" className="self-end underline" onClick={onToggleLocale}>
        {t('kiosk.language')}
      </button>
      {step === 'welcome' && (
        <StepFrame title={t('kiosk.welcome.title')}>
          <BigButton onClick={() => setStep('type')}>{t('kiosk.welcome.start')}</BigButton>
        </StepFrame>
      )}
      {step === 'type' && (
        <StepFrame title={t('kiosk.type.title')} onBack={reset}>
          <div role="group" aria-label={t('kiosk.type.title')} className="flex flex-wrap gap-4 justify-center">
            <BigButton
              onClick={() => {
                setMode('COUNTER')
                setStep('tent')
              }}
            >
              {t('kiosk.type.eat_here')}
            </BigButton>
            <BigButton
              onClick={() => {
                setMode('PICKUP')
                setTent(null)
                setStep('member')
              }}
            >
              {t('kiosk.type.take_away')}
            </BigButton>
          </div>
        </StepFrame>
      )}
      {step === 'tent' && (
        <TentStep
          onBack={() => setStep('type')}
          onDone={(value) => {
            setTent(value)
            setStep('member')
          }}
        />
      )}
      {step === 'member' && (
        <MemberStep api={api} onBack={() => setStep(mode === 'COUNTER' ? 'tent' : 'type')} onDone={finish} />
      )}
    </div>
  )
}

function StepFrame({ title, onBack, children }: { title: string; onBack?: () => void; children: ReactNode }) {
  const { t } = useI18n()
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    headingRef.current?.focus()
  }, [title])
  return (
    <section aria-labelledby="kiosk-step-title" className="flex flex-col gap-4 items-center w-full max-w-xl">
      <h1 id="kiosk-step-title" ref={headingRef} tabIndex={-1} className="text-3xl font-semibold">
        {title}
      </h1>
      {children}
      {onBack && (
        <button type="button" className="underline" onClick={onBack}>
          {t('kiosk.back')}
        </button>
      )}
    </section>
  )
}

function BigButton({ onClick, children, type = 'button', disabled }: {
  onClick?: () => void
  children: ReactNode
  type?: 'button' | 'submit'
  disabled?: boolean
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className="min-h-16 min-w-48 rounded-xl px-6 py-4 text-xl font-medium bg-black text-white disabled:opacity-50"
    >
      {children}
    </button>
  )
}

function FieldError({ id, messageKey }: { id: string; messageKey: MessageKey | null }) {
  const { t } = useI18n()
  return (
    <p id={id} role="alert" aria-live="assertive" className="text-red-700 min-h-6">
      {messageKey ? t(messageKey) : ''}
    </p>
  )
}

function TentStep({ onBack, onDone }: { onBack: () => void; onDone: (tent: string | null) => void }) {
  const { t } = useI18n()
  const [value, setValue] = useState('')
  const [error, setError] = useState<MessageKey | null>(null)

  function submit(event: FormEvent) {
    event.preventDefault()
    const tent = parseTent(value)
    if (!tent) return setError('kiosk.tent.invalid')
    onDone(tent)
  }

  return (
    <StepFrame title={t('kiosk.tent.title')} onBack={onBack}>
      <p>{t('kiosk.tent.hint')}</p>
      <form onSubmit={submit} className="flex flex-col gap-3 items-center" noValidate>
        <label htmlFor="kiosk-tent">{t('kiosk.tent.label')}</label>
        <input
          id="kiosk-tent"
          inputMode="numeric"
          dir="ltr"
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby="kiosk-tent-error"
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          className="text-3xl text-center border rounded-lg p-3 w-40"
        />
        <FieldError id="kiosk-tent-error" messageKey={error} />
        <BigButton type="submit">{t('kiosk.continue')}</BigButton>
      </form>
      <button type="button" className="underline" onClick={() => onDone(null)}>
        {t('kiosk.tent.skip')}
      </button>
    </StepFrame>
  )
}

function errorKeyFor(err: unknown): MessageKey {
  const code = (err as { code?: string } | null)?.code
  return code === 'RATE_LIMITED' ? 'kiosk.member.rate_limited' : 'kiosk.member.error'
}

function MemberStep({ api, onBack, onDone }: {
  api: KioskMemberApi
  onBack: () => void
  onDone: (member: IdentifiedMember | null) => void
}) {
  const { t } = useI18n()
  const [mode, setMode] = useState<MemberMode>('choose')
  const [phone, setPhone] = useState('')
  const [normalised, setNormalised] = useState<string | null>(null)
  const [otp, setOtp] = useState('')
  const [scan, setScan] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<MessageKey | null>(null)
  const [member, setMember] = useState<IdentifiedMember | null>(null)

  async function identify(request: IdentifyRequest) {
    setBusy(true)
    setError(null)
    try {
      setMember(await api.identify(request))
    } catch (err) {
      setError(errorKeyFor(err))
    } finally {
      setBusy(false)
    }
  }

  async function sendCode(event: FormEvent) {
    event.preventDefault()
    const value = normalisePhone(phone)
    if (!value) return setError('kiosk.member.phone_invalid')
    setBusy(true)
    setError(null)
    try {
      await api.requestOtp(value)
      setNormalised(value)
      setMode('otp')
    } catch (err) {
      setError(errorKeyFor(err))
    } finally {
      setBusy(false)
    }
  }

  function submitScan(event: FormEvent) {
    event.preventDefault()
    const request = parseMemberQr(scan)
    if (!request) {
      setScan('')
      return setError('kiosk.member.qr_invalid')
    }
    void identify(request)
  }

  if (member) {
    return (
      <StepFrame title={t('kiosk.member.welcome', { name: member.display_name })}>
        {member.tier && <p>{member.tier}</p>}
        <BigButton onClick={() => onDone(member)}>{t('kiosk.continue')}</BigButton>
      </StepFrame>
    )
  }

  const back = mode === 'choose' ? onBack : () => {
    setMode('choose')
    setError(null)
  }

  return (
    <StepFrame title={t('kiosk.member.title')} onBack={back}>
      <p>{t('kiosk.member.hint')}</p>
      {busy && <p role="status">{t('kiosk.busy')}</p>}
      {mode === 'choose' && (
        <div className="flex flex-wrap gap-4 justify-center">
          <BigButton onClick={() => setMode('phone')}>{t('kiosk.member.phone')}</BigButton>
          <BigButton onClick={() => setMode('qr')}>{t('kiosk.member.qr')}</BigButton>
        </div>
      )}
      {mode === 'phone' && (
        <form onSubmit={sendCode} className="flex flex-col gap-3 items-center" noValidate>
          <label htmlFor="kiosk-phone">{t('kiosk.member.phone_label')}</label>
          <input
            id="kiosk-phone"
            type="tel"
            dir="ltr"
            autoComplete="off"
            value={phone}
            aria-invalid={error ? true : undefined}
            aria-describedby="kiosk-member-error"
            onChange={(e) => setPhone(e.target.value)}
            className="text-2xl text-center border rounded-lg p-3"
          />
          <BigButton type="submit" disabled={busy}>{t('kiosk.member.send_code')}</BigButton>
        </form>
      )}
      {mode === 'otp' && normalised && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void identify({ phone: normalised, otp: otp.trim() })
          }}
          className="flex flex-col gap-3 items-center"
          noValidate
        >
          <label htmlFor="kiosk-otp">{t('kiosk.member.code_label', { phone: normalised })}</label>
          <input
            id="kiosk-otp"
            inputMode="numeric"
            dir="ltr"
            autoComplete="one-time-code"
            value={otp}
            aria-describedby="kiosk-member-error"
            onChange={(e) => setOtp(e.target.value)}
            className="text-2xl text-center border rounded-lg p-3"
          />
          <BigButton type="submit" disabled={busy || !otp.trim()}>{t('kiosk.member.verify')}</BigButton>
        </form>
      )}
      {mode === 'qr' && (
        <form onSubmit={submitScan} className="flex flex-col gap-3 items-center" noValidate>
          <p>{t('kiosk.member.qr_hint')}</p>
          {/* Keyboard-wedge scanners type the payload and press Enter into this field. */}
          <label htmlFor="kiosk-qr" className="sr-only">{t('kiosk.member.qr_label')}</label>
          <input
            id="kiosk-qr"
            dir="ltr"
            autoFocus
            autoComplete="off"
            value={scan}
            aria-describedby="kiosk-member-error"
            onChange={(e) => setScan(e.target.value)}
            className="border rounded-lg p-2 opacity-60"
          />
        </form>
      )}
      <FieldError id="kiosk-member-error" messageKey={error} />
      <button type="button" className="underline" onClick={() => onDone(null)}>
        {t('kiosk.member.skip')}
      </button>
    </StepFrame>
  )
}
