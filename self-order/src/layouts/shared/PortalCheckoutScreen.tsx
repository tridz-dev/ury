import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { CartEntry } from '../../hooks/useOrderingSession'
import type { CheckoutFields, PortalOtp } from '../../lib/api'
import { loadCustomerDetails, saveCustomerDetails } from '../../lib/cartStorage'
import type { WebOrderType } from '../../lib/entry'
import type { OrderError } from '../../lib/orderErrors'
import { toE164 } from '../../lib/phone'
import type { VerificationController } from '../../hooks/useOtpVerification'
import { useCheckoutQuote } from '../../hooks/useCheckoutQuote'
import { formatAmount, type CheckoutConfig, type QuoteRequest, type TipChoice } from '../../lib/checkoutQuote'
import { useI18n, type MessageKey } from '../../i18n'
import PhoneVerification from './PhoneVerification'
import SavedAddressPicker from './SavedAddressPicker'
import {
  HowWhenSection,
  NotesSection,
  OffersSection,
  PaymentSection,
  Section,
  SummarySection,
  TipSection,
  type PaymentChoice,
} from './checkout/CheckoutSections'

export interface PortalCheckoutScreenProps {
  orderType: WebOrderType
  cartItems: CartEntry[]
  cartCount: number
  /** Sum of menu prices. A preview only: the server prices the order. */
  cartTotal: number
  /** True while the order call is in flight; blocks a second submit. */
  submitting: boolean
  /** Last refusal or failure, already mapped to customer text. */
  error: OrderError | null
  /** Delivery areas from the server's context; free text when absent. */
  areas?: { name: string; label?: string; fee?: number }[]
  currency?: string | null
  /** Digits only, completes a national phone number. */
  defaultDialCode?: string
  /**
   * Fee and minimum as the server reported them. Never computed here: when
   * the server has not sent them yet, only a notice is shown.
   */
  quote?: { delivery_fee?: number | null; min_total?: number | null } | null
  /** Optional phone verification (portal OTP). Absent or disabled: the step is not shown. */
  verification?: VerificationController
  /** Account endpoints (from the portal context); with a verified phone they offer saved addresses and the account screens. */
  accountOtp?: PortalOtp
  onMyOrders?: () => void
  onSavedAddresses?: () => void
  /** Ordering session, for the quote call. */
  session?: string
  /** Server checkout config (quote endpoint, notes limit, legal link); absent = preview only. */
  checkout?: CheckoutConfig | null
  /** Online payment is configured for this order type; the status page runs the provider sheet. */
  onlineAvailable?: boolean
  /** Registry mode switch, offered when the address is outside the delivery area. */
  onSwitchToPickup?: () => void
  onSubmit: (fields: CheckoutFields) => void
}

type FieldErrors = Partial<Record<'name' | 'phone' | 'address' | 'area', MessageKey>>

export function validateCheckout(
  values: { name: string; phone: string; address: string; area: string; loyalty?: boolean },
  orderType: WebOrderType,
  hasAreas: boolean,
  defaultDialCode?: string,
): { fields: CheckoutFields | null; errors: FieldErrors } {
  const errors: FieldErrors = {}
  const name = values.name.trim()
  if (!name) errors.name = 'checkout.details.name_error'
  const phone = toE164(values.phone, defaultDialCode)
  if (!phone) errors.phone = 'checkout.details.phone_error'
  const address = values.address.trim()
  const area = values.area.trim()
  if (orderType === 'Delivery') {
    if (!address) errors.address = 'checkout.details.address_error'
    if (hasAreas && !area) errors.area = 'checkout.details.area_error'
  }
  if (Object.keys(errors).length > 0 || !phone) return { fields: null, errors }
  return {
    fields: {
      name,
      phone,
      loyalty_opt_in: values.loyalty ?? true,
      ...(orderType === 'Delivery' ? { address, ...(area ? { area } : {}) } : {}),
    },
    errors,
  }
}

/**
 * Web checkout, same sections and order as the native one:
 * how and when, deliver to, your details, offers and rewards, tip, notes,
 * payment, summary, legal line and a sticky place bar. Sections that need
 * the server quote hide while the quote endpoint is not configured, and
 * offers only show for a member identified through phone verification.
 */
function PortalCheckoutScreen({
  orderType,
  cartItems,
  cartCount,
  cartTotal,
  submitting,
  error,
  areas,
  defaultDialCode,
  quote: previewQuote,
  currency,
  verification,
  accountOtp,
  onMyOrders,
  onSavedAddresses,
  session,
  checkout,
  onlineAvailable = false,
  onSwitchToPickup,
  onSubmit,
}: PortalCheckoutScreenProps) {
  const { t } = useI18n()
  const isDelivery = orderType === 'Delivery'
  const [saved] = useState(loadCustomerDetails)
  const [name, setName] = useState(saved.name ?? '')
  const [phone, setPhone] = useState(saved.phone ?? '')
  const [address, setAddress] = useState(saved.address ?? '')
  const [area, setArea] = useState(saved.area ?? '')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [loyalty, setLoyalty] = useState(true)
  const [scheduledFor, setScheduledFor] = useState<string | null>(null)
  const [couponCode, setCouponCode] = useState<string | null>(null)
  const [points, setPoints] = useState(0)
  const [tip, setTip] = useState<TipChoice>({ kind: 'none' })
  const [notes, setNotes] = useState('')
  const [contactless, setContactless] = useState(false)
  const [payment, setPayment] = useState<PaymentChoice>(onlineAvailable ? 'online' : 'counter')
  const hasAreas = isDelivery && !!areas && areas.length > 0
  const verifiedPhone = verification?.enabled ? verification.verified?.phone ?? null : null
  const verifiedToken = verifiedPhone ? verification?.tokenFor(verifiedPhone) ?? null : null
  const verifiedNow = verifiedPhone && verifiedToken ? { phone: verifiedPhone, token: verifiedToken } : null
  // A one-tap WhatsApp link session (possibly arriving after this screen opened) fills only the fields still empty.
  const linkSession = verification?.enabled && verification.verified?.via === 'wa' ? verification.verified : null
  const linkPhone = linkSession?.phone ?? null
  const linkName = linkSession?.member?.display_name || linkSession?.name || null
  useEffect(() => {
    if (linkPhone) setPhone((p) => p || linkPhone)
    if (linkName) setName((n) => n || linkName)
  }, [linkPhone, linkName])
  const accountOn = !!verifiedNow && !!accountOtp?.account
  const memberIdentified = !!verifiedNow

  const benefits = useMemo(() => {
    if (!memberIdentified) return undefined
    const b: { coupon_code?: string; points?: number } = {}
    if (couponCode) b.coupon_code = couponCode
    if (points > 0) b.points = points
    return Object.keys(b).length ? b : undefined
  }, [memberIdentified, couponCode, points])

  const request: QuoteRequest | null = useMemo(() => {
    if (!checkout?.endpoints?.quote || cartItems.length === 0) return null
    return {
      service_mode: orderType,
      items: cartItems.map((e) => ({
        item: e.item.item,
        qty: e.qty,
        ...(e.variant ? { variant: e.variant } : {}),
        ...(e.addons && e.addons.length ? { addons: e.addons } : {}),
      })),
      ...(isDelivery && area ? { area } : {}),
      ...(scheduledFor ? { scheduled_for: scheduledFor } : {}),
      ...(benefits ? { benefits } : {}),
      ...(tip.kind !== 'none' ? { tip } : {}),
      ...(verifiedPhone && verifiedToken ? { phone: verifiedPhone, otp_token: verifiedToken } : {}),
    }
  }, [checkout, cartItems, orderType, isDelivery, area, scheduledFor, benefits, tip, verifiedPhone, verifiedToken])

  const { quote, loading } = useCheckoutQuote(checkout?.endpoints?.quote, session, request)

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    const values = { name, phone, address, area }
    const { fields, errors } = validateCheckout({ ...values, loyalty }, orderType, hasAreas, defaultDialCode)
    setFieldErrors(errors)
    if (!fields) return
    const token = verification?.enabled ? verification.tokenFor(fields.phone) : null
    if (verification?.enabled && verification.required && !token) {
      setFieldErrors({ phone: 'checkout.details.verify_error' })
      return
    }
    saveCustomerDetails(values)
    const extra: Partial<CheckoutFields> = {}
    if (notes.trim()) extra.notes = notes.trim()
    if (tip.kind !== 'none') extra.tip = JSON.stringify(tip)
    if (benefits) extra.benefits = JSON.stringify(benefits)
    if (quote?.quote_id) extra.quote_id = quote.quote_id
    if (scheduledFor) extra.scheduled_for = scheduledFor
    if (isDelivery && contactless) extra.contactless = 1
    if (onlineAvailable) extra.payment_method = payment
    onSubmit({ ...fields, ...extra, ...(token ? { otp_token: token } : {}) })
  }

  // The fee depends on the chosen area; the server still decides the real one.
  const areaFee = hasAreas ? areas!.find((a) => a.name === area)?.fee : undefined
  const shownFee = areaFee != null ? areaFee : previewQuote?.delivery_fee
  const outOfArea = isDelivery && quote?.delivery != null && !quote.delivery.in_area
  const shortBy = !!quote?.min_order && Number(quote.min_order.short_by) > 0
  const blocked = submitting || cartItems.length === 0 || outOfArea || shortBy
  const total = quote ? formatAmount(quote.total, quote.currency) : formatAmount(cartTotal + (isDelivery && shownFee ? shownFee : 0), currency)

  const inputClass = 'w-full rounded-md border bg-background px-3 py-3 text-base'

  return (
    <form onSubmit={handleSubmit} noValidate className="mx-auto w-full max-w-2xl space-y-4 px-4 pb-28 pt-4" data-testid="portal-checkout">
      <HowWhenSection isDelivery={isDelivery} quote={quote} scheduledFor={scheduledFor} onSchedule={setScheduledFor} />

      {isDelivery && (
        <Section id="co-address" title={t('checkout.address.title')}>
          {accountOn && verifiedNow && accountOtp?.account?.addresses && (
            <SavedAddressPicker
              otp={accountOtp}
              phone={verifiedNow.phone}
              token={verifiedNow.token}
              fillDefault={!address.trim()}
              onPick={(a) => {
                setAddress(a.address)
                setArea(hasAreas && a.area && areas!.some((x) => x.name === a.area) ? a.area : '')
              }}
              onExpired={() => verification?.expire()}
            />
          )}
          {hasAreas && (
            <Field id="co-area" label={t('checkout.address.area')} error={fieldErrors.area && t(fieldErrors.area)}>
              <select
                id="co-area"
                className={inputClass}
                value={area}
                onChange={(e) => setArea(e.target.value)}
                aria-invalid={!!fieldErrors.area}
              >
                <option value="">{t('checkout.address.area_choose')}</option>
                {areas!.map((a) => (
                  <option key={a.name} value={a.name}>
                    {a.label || a.name}{a.fee != null ? ` (${formatAmount(a.fee, currency)})` : ''}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field id="co-address-input" label={t('checkout.address.label')} error={fieldErrors.address && t(fieldErrors.address)}>
            <textarea
              id="co-address-input"
              className={inputClass}
              rows={3}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              autoComplete="street-address"
              aria-invalid={!!fieldErrors.address}
            />
          </Field>
          {outOfArea && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive" data-testid="co-out-of-area">
              {t('checkout.address.out_of_area')}
              {onSwitchToPickup && (
                <button type="button" className="rounded-md border border-destructive px-3 py-1.5 font-medium" onClick={onSwitchToPickup}>
                  {t('checkout.address.switch_pickup')}
                </button>
              )}
            </div>
          )}
          {checkout?.contactless_enabled && (
            <label className="flex items-center justify-between gap-2 text-sm font-medium">
              {t('checkout.address.contactless')}
              <input type="checkbox" role="switch" className="h-5 w-5" checked={contactless} onChange={(e) => setContactless(e.target.checked)} />
            </label>
          )}
        </Section>
      )}

      <Section id="co-details" title={t('checkout.details.title')}>
        <Field id="co-name" label={t('checkout.details.name')} error={fieldErrors.name && t(fieldErrors.name)}>
          <input
            id="co-name"
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            aria-invalid={!!fieldErrors.name}
          />
        </Field>
        <Field id="co-phone" label={t('checkout.details.phone')} error={fieldErrors.phone && t(fieldErrors.phone)}>
          <input
            id="co-phone"
            dir="ltr"
            className={inputClass}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder={`+${defaultDialCode || '966'} 55 123 4567`}
            aria-invalid={!!fieldErrors.phone}
          />
        </Field>
        {verification?.enabled && (
          <PhoneVerification controller={verification} phone={toE164(phone, defaultDialCode)} />
        )}
        {!memberIdentified && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={loyalty} onChange={(e) => setLoyalty(e.target.checked)} className="h-5 w-5" />
            {t('checkout.details.earn')}
          </label>
        )}
        {accountOn && (onMyOrders || onSavedAddresses) && (
          <nav aria-label={t('checkout.account')} className="flex flex-wrap gap-2" data-testid="account-links">
            {onMyOrders && accountOtp?.account?.orders && (
              <button type="button" className="rounded-md border px-3 py-2 text-sm font-medium" onClick={onMyOrders}>
                {t('checkout.my_orders')}
              </button>
            )}
            {onSavedAddresses && accountOtp?.account?.addresses && (
              <button type="button" className="rounded-md border px-3 py-2 text-sm font-medium" onClick={onSavedAddresses}>
                {t('checkout.saved_addresses')}
              </button>
            )}
          </nav>
        )}
      </Section>

      <OffersSection
        quote={quote}
        memberIdentified={memberIdentified}
        couponCode={couponCode}
        points={points}
        onApplyCoupon={setCouponCode}
        onRemoveCoupon={() => setCouponCode(null)}
        onPoints={setPoints}
      />

      <TipSection quote={quote} tip={tip} onTip={setTip} />

      <NotesSection maxLength={checkout?.notes_max_length} value={notes} onChange={setNotes} />

      <PaymentSection
        isDelivery={isDelivery}
        onlineAvailable={onlineAvailable}
        providerLabel={checkout?.provider_label}
        value={payment}
        onChange={setPayment}
      />

      <SummarySection
        items={cartItems.map((e) => ({
          key: e.key ?? e.item.item,
          name: e.item.item_name,
          qty: e.qty,
          options: e.optionNames,
          amount: e.qty * (e.unitPrice ?? e.item.rate),
        }))}
        itemCount={cartCount}
        quote={quote}
        loading={loading}
        previewSubtotal={cartTotal}
        previewFee={shownFee}
        previewMin={previewQuote?.min_total}
        isDelivery={isDelivery}
        currency={currency}
      />

      {checkout?.legal_url && (
        <p className="text-center text-xs text-muted-foreground" data-testid="co-legal">
          {t('checkout.legal')}{' '}
          <a href={checkout.legal_url} target="_blank" rel="noreferrer" className="underline">
            {t('checkout.legal.terms')}
          </a>
        </p>
      )}

      {error && (
        <div role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {error.message}
        </div>
      )}

      <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 px-4 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] pt-3 backdrop-blur" data-testid="co-paybar">
        <div className="mx-auto flex w-full max-w-2xl items-center gap-3">
          <div className="min-w-0">
            <span className="block text-xs text-muted-foreground">{t('checkout.summary.total')}</span>
            <span className="font-display text-lg font-semibold" data-testid="co-paybar-total">{total}</span>
          </div>
          <button
            type="submit"
            disabled={blocked}
            className="ms-auto flex-1 rounded-md bg-primary py-3 font-medium text-primary-foreground disabled:opacity-50 sm:max-w-xs"
          >
            {submitting
              ? t('checkout.placing')
              : onlineAvailable && payment === 'online'
                ? t('checkout.pay', { total })
                : t('checkout.place')}
          </button>
        </div>
      </div>
    </form>
  )
}

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string
  label: string
  error?: string
  children: React.ReactNode
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      {children}
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
    </div>
  )
}

export default PortalCheckoutScreen
