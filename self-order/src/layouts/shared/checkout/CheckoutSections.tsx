import { useState, type ReactNode } from 'react'
import { useI18n } from '../../../i18n'
import {
  formatAmount,
  isPositive,
  type QuoteResponse,
  type QuoteSlot,
  type TipChoice,
} from '../../../lib/checkoutQuote'

/** Section card shared by every checkout block (same order as the native checkout). */
export function Section({ id, title, children, action }: { id: string; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} data-testid={id} className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 id={`${id}-title`} className="text-sm font-semibold text-muted-foreground">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  )
}

export function CheckoutStepper() {
  const { t } = useI18n()
  const steps = [t('checkout.step.cart'), t('checkout.step.checkout'), t('checkout.step.pay')]
  return (
    <ol className="flex items-center gap-2 text-xs" data-testid="checkout-stepper">
      {steps.map((name, i) => {
        const done = i === 0
        const current = i === 1
        return (
          <li
            key={name}
            aria-current={current ? 'step' : undefined}
            aria-label={t('checkout.step.label', { n: i + 1, name })}
            className="flex flex-1 items-center gap-2"
          >
            <span
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                done || current ? 'bg-primary text-primary-foreground' : 'border text-muted-foreground'
              }`}
            >
              {i + 1}
            </span>
            <span className={current ? 'font-semibold' : 'text-muted-foreground'}>{name}</span>
            {i < steps.length - 1 && <span className="h-px flex-1 bg-border" aria-hidden="true" />}
          </li>
        )
      })}
    </ol>
  )
}

export function HowWhenSection({
  isDelivery,
  quote,
  scheduledFor,
  onSchedule,
}: {
  isDelivery: boolean
  quote: QuoteResponse | null
  scheduledFor: string | null
  onSchedule: (slot: string | null) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const eta = quote?.delivery?.eta_seconds ?? quote?.asap_eta_seconds ?? null
  const scheduling = !!quote?.slots?.scheduling
  const slots: QuoteSlot[] = quote?.slots?.slots ?? []
  const chosen = slots.find((s) => s.start === scheduledFor)
  const timeLabel = chosen
    ? chosen.label
    : eta
      ? t('checkout.how.asap_eta', { n: Math.max(1, Math.round(eta / 60)) })
      : t('checkout.how.asap')
  return (
    <Section id="co-how" title={t('checkout.how.title')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-primary/10 px-3 py-1 text-sm font-medium text-primary" data-testid="co-mode">
          {isDelivery ? t('checkout.how.delivery') : t('checkout.how.pickup')}
        </span>
        <span className="text-sm" data-testid="co-time">
          {timeLabel}
        </span>
        {scheduling && (
          <button
            type="button"
            className="ms-auto rounded-md border px-3 py-1.5 text-sm font-medium"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {t('checkout.how.schedule')}
          </button>
        )}
      </div>
      {scheduling && open && (
        <div role="radiogroup" aria-label={t('checkout.how.slot_title')} className="flex flex-wrap gap-2" data-testid="co-slots">
          <SlotChip label={t('checkout.how.asap')} selected={!scheduledFor} onClick={() => onSchedule(null)} />
          {slots.length === 0 && <p className="text-sm text-muted-foreground">{t('checkout.how.slot_none')}</p>}
          {slots.map((s) => (
            <SlotChip
              key={s.start}
              label={s.label}
              disabled={!s.available}
              selected={s.start === scheduledFor}
              onClick={() => onSchedule(s.start)}
            />
          ))}
        </div>
      )}
    </Section>
  )
}

function SlotChip({ label, selected, disabled, onClick }: { label: string; selected: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onClick}
      className={`rounded-full border px-3 py-1.5 text-sm disabled:opacity-40 ${selected ? 'border-primary bg-primary text-primary-foreground' : ''}`}
    >
      {label}
    </button>
  )
}

export function OffersSection({
  quote,
  memberIdentified,
  couponCode,
  points,
  onApplyCoupon,
  onRemoveCoupon,
  onPoints,
}: {
  quote: QuoteResponse | null
  memberIdentified: boolean
  couponCode: string | null
  points: number
  onApplyCoupon: (code: string) => void
  onRemoveCoupon: () => void
  onPoints: (points: number) => void
}) {
  const { t } = useI18n()
  const [sheet, setSheet] = useState(false)
  const [code, setCode] = useState('')
  const benefits = quote?.benefits ?? null
  const earn = quote?.rewards_preview?.points_estimate ?? 0
  // No-op rewards adapter (benefits null) and no earn preview: nothing to show.
  if (!benefits && !earn) return null
  const money = (a: string) => formatAmount(a, quote?.currency)
  const coupon = benefits?.applied.find((b) => b.kind === 'coupon' || b.kind === 'reward')
  const p = benefits?.points ?? null
  const appliedPointsValue = p && p.step > 0 ? (Number(p.value_per_step) * (points / p.step)).toFixed(2) : '0'

  return (
    <Section id="co-offers" title={t('checkout.offers.title')}>
      {!memberIdentified && benefits && <p className="text-sm text-muted-foreground">{t('checkout.offers.member_hint')}</p>}
      {memberIdentified && benefits && (
        <>
          {coupon && (
            <div className="flex flex-wrap items-center gap-2" data-testid="co-applied">
              <span
                className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm ${
                  coupon.status === 'ok' ? 'bg-success/10 text-success' : 'bg-destructive/10 text-destructive'
                }`}
              >
                {coupon.label}
                {coupon.status === 'ok' && isPositive(coupon.amount) && <span>−{money(coupon.amount)}</span>}
                <button type="button" aria-label={t('checkout.offers.remove', { label: coupon.label })} onClick={onRemoveCoupon}>
                  ×
                </button>
              </span>
              {coupon.status === 'invalid' && (
                <p role="alert" className="w-full text-xs text-destructive">
                  {coupon.reason || t('checkout.offers.invalid')}
                </p>
              )}
            </div>
          )}
          <button
            type="button"
            className="flex w-full items-center justify-between rounded-lg border px-3 py-3 text-start text-sm font-medium"
            onClick={() => setSheet(true)}
          >
            {t('checkout.offers.coupon')}
            <span aria-hidden="true" className="rtl:rotate-180">›</span>
          </button>
          {p && p.balance > 0 && p.max_for_cart > 0 && (
            <div className="space-y-2" data-testid="co-points">
              <label className="flex items-center justify-between gap-2 text-sm font-medium">
                <span>
                  {t('checkout.offers.points')}
                  <span className="block text-xs font-normal text-muted-foreground">{t('checkout.offers.balance', { n: p.balance })}</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="h-5 w-5 accent-[hsl(var(--primary))]"
                  checked={points > 0}
                  onChange={(e) => onPoints(e.target.checked ? p.max_for_cart : 0)}
                />
              </label>
              {points > 0 && (
                <>
                  <input
                    type="range"
                    aria-label={t('checkout.offers.points')}
                    min={p.step}
                    max={p.max_for_cart}
                    step={p.step}
                    value={points}
                    onChange={(e) => onPoints(Number(e.target.value))}
                    className="w-full accent-[hsl(var(--primary))]"
                  />
                  <p className="text-sm text-success" data-testid="co-points-value">
                    {t('checkout.offers.points_value', {
                      n: points,
                      money: money(points === p.applied ? p.applied_value : appliedPointsValue),
                    })}
                  </p>
                </>
              )}
            </div>
          )}
        </>
      )}
      {earn > 0 && (
        <p className="text-sm" data-testid="co-earn">
          {t('checkout.offers.earn', { n: earn })}
        </p>
      )}
      {sheet && benefits && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="presentation">
          <div role="dialog" aria-modal="true" aria-labelledby="co-coupon-title" className="w-full max-w-md space-y-3 rounded-t-2xl bg-background p-5 shadow-xl sm:rounded-2xl" data-testid="co-coupon-sheet">
            <div className="flex items-center justify-between">
              <h2 id="co-coupon-title" className="text-lg font-semibold">{t('checkout.offers.coupon')}</h2>
              <button type="button" className="rounded-md px-2 py-1 text-sm" onClick={() => setSheet(false)}>
                {t('checkout.offers.close')}
              </button>
            </div>
            <div className="flex gap-2">
              <label htmlFor="co-coupon-code" className="sr-only">{t('checkout.offers.code')}</label>
              <input
                id="co-coupon-code"
                className="flex-1 rounded-md border bg-background px-3 py-2 uppercase"
                placeholder={t('checkout.offers.code')}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoCapitalize="characters"
              />
              <button
                type="button"
                disabled={!code.trim()}
                className="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50"
                onClick={() => {
                  onApplyCoupon(code.trim())
                  setSheet(false)
                }}
              >
                {t('checkout.offers.apply')}
              </button>
            </div>
            <h3 className="text-sm font-medium text-muted-foreground">{t('checkout.offers.available')}</h3>
            {benefits.available.length === 0 && <p className="text-sm text-muted-foreground">{t('checkout.offers.none')}</p>}
            <ul className="max-h-72 space-y-2 overflow-y-auto">
              {benefits.available.map((b) => (
                <li key={`${b.kind}:${b.ref}`}>
                  <button
                    type="button"
                    disabled={!b.eligible}
                    aria-pressed={couponCode === b.ref}
                    className="w-full rounded-lg border p-3 text-start disabled:opacity-60"
                    onClick={() => {
                      onApplyCoupon(b.ref)
                      setSheet(false)
                    }}
                  >
                    <span className="flex justify-between gap-2 font-medium">
                      {b.title}
                      {b.savings && <span className="text-success">−{money(b.savings)}</span>}
                    </span>
                    {b.condition && <span className="block text-xs text-muted-foreground">{b.condition}</span>}
                    {!b.eligible && b.reason && <span className="block text-xs text-destructive">{b.reason}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Section>
  )
}

export function TipSection({
  quote,
  tip,
  onTip,
}: {
  quote: QuoteResponse | null
  tip: TipChoice
  onTip: (tip: TipChoice) => void
}) {
  const { t } = useI18n()
  const [custom, setCustom] = useState(false)
  const options = quote?.tip_options
  if (!options || options.presets.length === 0) return null
  const isSel = (k: string, v?: string) => tip.kind === k && (tip.kind === 'none' || (tip as { value: string }).value === v)
  return (
    <Section id="co-tip" title={t('checkout.tip.title')}>
      <div role="radiogroup" aria-label={t('checkout.tip.title')} className="flex flex-wrap gap-2">
        <SlotChip label={t('checkout.tip.none')} selected={tip.kind === 'none' && !custom} onClick={() => { setCustom(false); onTip({ kind: 'none' }) }} />
        {options.presets.map((p) => (
          <SlotChip
            key={`${p.kind}:${p.value}`}
            label={p.label}
            selected={!custom && isSel(p.kind, p.value)}
            onClick={() => { setCustom(false); onTip({ kind: p.kind, value: p.value }) }}
          />
        ))}
        {options.custom_max && (
          <SlotChip label={t('checkout.tip.custom')} selected={custom} onClick={() => setCustom(true)} />
        )}
      </div>
      {custom && options.custom_max && (
        <div>
          <label htmlFor="co-tip-custom" className="mb-1 block text-sm font-medium">{t('checkout.tip.custom_label')}</label>
          <input
            id="co-tip-custom"
            type="number"
            inputMode="decimal"
            min={0}
            max={Number(options.custom_max)}
            className="w-full rounded-md border bg-background px-3 py-2"
            placeholder={formatAmount(0, quote?.currency)}
            onChange={(e) => {
              const v = Math.min(Math.max(0, Number(e.target.value) || 0), Number(options.custom_max))
              onTip(v > 0 ? { kind: 'amount', value: v.toFixed(2) } : { kind: 'none' })
            }}
          />
        </div>
      )}
    </Section>
  )
}

export function NotesSection({ maxLength, value, onChange }: { maxLength?: number; value: string; onChange: (v: string) => void }) {
  const { t } = useI18n()
  if (!maxLength) return null
  return (
    <Section id="co-notes" title={t('checkout.notes.title')}>
      <label htmlFor="co-notes-input" className="sr-only">{t('checkout.notes.label')}</label>
      <textarea
        id="co-notes-input"
        rows={2}
        maxLength={maxLength}
        placeholder={t('checkout.notes.label')}
        className="w-full rounded-md border bg-background px-3 py-2 text-base"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className="text-end text-xs text-muted-foreground">{t('checkout.notes.count', { n: value.length, max: maxLength })}</p>
    </Section>
  )
}

export type PaymentChoice = 'online' | 'counter'

export function PaymentSection({
  isDelivery,
  onlineAvailable,
  providerLabel,
  value,
  onChange,
}: {
  isDelivery: boolean
  onlineAvailable: boolean
  providerLabel?: string | null
  value: PaymentChoice
  onChange: (v: PaymentChoice) => void
}) {
  const { t } = useI18n()
  const counterTitle = isDelivery ? t('checkout.payment.cod') : t('checkout.payment.counter')
  const counterHint = isDelivery ? t('checkout.payment.cod_hint') : t('checkout.payment.counter_hint')
  if (!onlineAvailable) {
    return (
      <Section id="co-payment" title={t('checkout.payment.title')}>
        <p className="text-sm font-medium">{counterTitle}</p>
        <p className="text-xs text-muted-foreground">{counterHint}</p>
      </Section>
    )
  }
  const card = (v: PaymentChoice, title: string, hint: string) => (
    <label className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${value === v ? 'border-primary ring-1 ring-primary' : ''}`}>
      <input type="radio" name="co-payment" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={value === v} onChange={() => onChange(v)} />
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  )
  return (
    <Section id="co-payment" title={t('checkout.payment.title')}>
      <div role="radiogroup" aria-label={t('checkout.payment.title')} className="grid gap-2 sm:grid-cols-2">
        {card('online', t('checkout.payment.online'), t('checkout.payment.online_hint', { provider: providerLabel || t('checkout.payment.online') }))}
        {card('counter', counterTitle, counterHint)}
      </div>
    </Section>
  )
}

export function SummarySection({
  items,
  itemCount,
  quote,
  loading,
  previewSubtotal,
  previewFee,
  previewMin,
  isDelivery,
  currency,
}: {
  items: { key: string; name: string; qty: number; options?: string[]; amount: number }[]
  itemCount: number
  quote: QuoteResponse | null
  loading: boolean
  previewSubtotal: number
  previewFee?: number | null
  previewMin?: number | null
  isDelivery: boolean
  currency?: string | null
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(true)
  const cur = quote?.currency ?? currency
  const money = (a: string | number) => formatAmount(a, cur)
  return (
    <Section
      id="co-summary"
      title={t('checkout.summary.title')}
      action={
        <button type="button" className="text-xs font-medium text-primary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? t('checkout.summary.hide') : t('checkout.summary.show')}
        </button>
      }
    >
      {open && (
        <ul className="space-y-1 text-sm">
          {items.map((it) => (
            <li key={it.key} className="flex justify-between gap-2">
              <span>
                {it.name} × {it.qty}
                {it.options && it.options.length > 0 && <span className="block text-xs text-muted-foreground">{it.options.join(' · ')}</span>}
              </span>
              <span className="whitespace-nowrap">{money(it.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      <dl className="space-y-1 border-t pt-2 text-sm" aria-busy={loading}>
        {quote ? (
          <>
            <Row label={t('checkout.summary.subtotal')} value={money(quote.subtotal)} />
            {quote.discounts.map((d) => (
              <Row key={`${d.source}:${d.ref}`} label={d.label} value={`−${money(d.amount)}`} tone="success" testId={`co-discount-${d.source}`} />
            ))}
            {quote.charges.map((c) => (
              <Row key={c.code + c.label} label={c.label} value={money(c.amount)} testId={c.code === 'delivery' ? 'delivery-fee' : `co-charge-${c.code}`} />
            ))}
            <Row label={t('checkout.summary.total')} value={money(quote.total)} strong testId="co-total" />
          </>
        ) : (
          <>
            <Row label={t('checkout.summary.items', { n: itemCount })} value={money(previewSubtotal)} />
            {isDelivery && previewFee != null && <Row label={t('checkout.summary.delivery')} value={money(previewFee)} testId="delivery-fee" />}
            {isDelivery && previewMin != null && previewMin > 0 && <Row label={t('checkout.summary.min')} value={money(previewMin)} testId="min-order" />}
          </>
        )}
      </dl>
      {loading && <p className="text-xs text-muted-foreground">{t('checkout.summary.updating')}</p>}
      {quote && isPositive(quote.savings) && (
        <p className="rounded-md bg-success/10 px-3 py-2 text-sm font-medium text-success" data-testid="co-savings">
          {t('checkout.summary.savings', { money: money(quote.savings) })}
        </p>
      )}
      {quote?.min_order && isPositive(quote.min_order.short_by) && (
        <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="co-short-by">
          {t('checkout.summary.short_by', { money: money(quote.min_order.short_by) })}
        </p>
      )}
      {!quote && isDelivery && previewFee == null && previewMin == null && (
        <p className="text-xs text-muted-foreground">{t('checkout.summary.fee_notice')}</p>
      )}
    </Section>
  )
}

function Row({ label, value, strong, tone, testId }: { label: string; value: string; strong?: boolean; tone?: 'success'; testId?: string }) {
  return (
    <div
      className={`flex justify-between gap-2 ${strong ? 'border-t pt-2 font-display text-lg font-semibold' : ''} ${tone === 'success' ? 'text-success' : ''}`}
      data-testid={testId}
    >
      <dt>{label}</dt>
      <dd className="whitespace-nowrap">{value}</dd>
    </div>
  )
}
