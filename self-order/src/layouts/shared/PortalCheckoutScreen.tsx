import { useState, type FormEvent } from 'react'
import type { CartEntry } from '../../hooks/useOrderingSession'
import type { CheckoutFields } from '../../lib/api'
import { loadCustomerDetails, saveCustomerDetails } from '../../lib/cartStorage'
import type { WebOrderType } from '../../lib/entry'
import type { OrderError } from '../../lib/orderErrors'
import { toE164 } from '../../lib/phone'
import { formatMoney } from '../../lib/cartLine'
import type { VerificationController } from '../../hooks/useOtpVerification'
import PhoneVerification from './PhoneVerification'
import SavedAddressPicker from './SavedAddressPicker'
import type { PortalOtp } from '../../lib/api'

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
  onSubmit: (fields: CheckoutFields) => void
}

type FieldErrors = Partial<Record<'name' | 'phone' | 'address' | 'area', string>>

export function validateCheckout(
  values: { name: string; phone: string; address: string; area: string; loyalty?: boolean },
  orderType: WebOrderType,
  hasAreas: boolean,
  defaultDialCode?: string,
): { fields: CheckoutFields | null; errors: FieldErrors } {
  const errors: FieldErrors = {}
  const name = values.name.trim()
  if (!name) errors.name = 'Enter your name.'
  const phone = toE164(values.phone, defaultDialCode)
  if (!phone) errors.phone = 'Enter a valid phone number with country code, for example +966 55 123 4567.'
  const address = values.address.trim()
  const area = values.area.trim()
  if (orderType === 'Delivery') {
    if (!address) errors.address = 'Enter your delivery address.'
    if (hasAreas && !area) errors.area = 'Choose your area.'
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

function PortalCheckoutScreen({
  orderType,
  cartItems,
  cartCount,
  cartTotal,
  submitting,
  error,
  areas,
  defaultDialCode,
  quote,
  currency,
  verification,
  accountOtp,
  onMyOrders,
  onSavedAddresses,
  onSubmit,
}: PortalCheckoutScreenProps) {
  const isDelivery = orderType === 'Delivery'
  const [saved] = useState(loadCustomerDetails)
  const [name, setName] = useState(saved.name ?? '')
  const [phone, setPhone] = useState(saved.phone ?? '')
  const [address, setAddress] = useState(saved.address ?? '')
  const [area, setArea] = useState(saved.area ?? '')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [loyalty, setLoyalty] = useState(true)
  const hasAreas = isDelivery && !!areas && areas.length > 0
  const verifiedPhone = verification?.enabled ? verification.verified?.phone ?? null : null
  const verifiedToken = verifiedPhone ? verification?.tokenFor(verifiedPhone) ?? null : null
  const verifiedNow = verifiedPhone && verifiedToken ? { phone: verifiedPhone, token: verifiedToken } : null
  const accountOn = !!verifiedNow && !!accountOtp?.account

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    const values = { name, phone, address, area }
    const { fields, errors } = validateCheckout({ ...values, loyalty }, orderType, hasAreas, defaultDialCode)
    setFieldErrors(errors)
    if (!fields) return
    const token = verification?.enabled ? verification.tokenFor(fields.phone) : null
    if (verification?.enabled && verification.required && !token) {
      setFieldErrors({ phone: 'Verify your phone to place this order.' })
      return
    }
    saveCustomerDetails(values)
    onSubmit(token ? { ...fields, otp_token: token } : fields)
  }

  // The fee depends on the chosen area; the server still decides the real one.
  const areaFee = hasAreas ? areas!.find((a) => a.name === area)?.fee : undefined
  const shownFee = areaFee != null ? areaFee : quote?.delivery_fee
  const shownMin = quote?.min_total
  const money = (n: number) => formatMoney(n, currency)
  const hasQuote = shownFee != null || shownMin != null

  const inputClass = 'w-full rounded-md border bg-background px-3 py-3 text-base'

  return (
    <form onSubmit={handleSubmit} noValidate className="mx-4 mt-4 space-y-4 pb-8">
      <section className="rounded-lg border p-3">
        <h2 className="mb-2 text-sm font-medium text-muted-foreground">Order summary</h2>
        <ul className="space-y-1 text-sm">
          {cartItems.map((entry) => (
            <li key={entry.item.item} className="flex justify-between gap-2">
              <span>
                {entry.item.item_name} × {entry.qty}
                {entry.optionNames && entry.optionNames.length > 0 && (
                  <span className="block text-xs text-muted-foreground">{entry.optionNames.join(' · ')}</span>
                )}
              </span>
              <span className="whitespace-nowrap">{money(entry.qty * (entry.unitPrice ?? entry.item.rate))}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-2 space-y-1 border-t pt-2 text-sm">
          <div className="flex justify-between">
            <dt>
              Items ({cartCount})
            </dt>
            <dd>{money(cartTotal)}</dd>
          </div>
          {isDelivery && shownFee != null && (
            <div className="flex justify-between" data-testid="delivery-fee">
              <dt>Delivery fee</dt>
              <dd>{money(shownFee)}</dd>
            </div>
          )}
          {isDelivery && shownMin != null && shownMin > 0 && (
            <div className="flex justify-between" data-testid="min-order">
              <dt>Minimum order</dt>
              <dd>{money(shownMin)}</dd>
            </div>
          )}
        </dl>
        {isDelivery && !hasQuote && (
          <p className="mt-2 text-xs text-muted-foreground">
            The delivery fee and any minimum order are set by the restaurant and shown on your order once it is placed.
          </p>
        )}
      </section>

      <section className="space-y-3 rounded-lg border p-3">
        <h2 className="text-sm font-medium text-muted-foreground">Your details</h2>
        <Field id="co-name" label="Name" error={fieldErrors.name}>
          <input
            id="co-name"
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            aria-invalid={!!fieldErrors.name}
          />
        </Field>
        <Field id="co-phone" label="Phone" error={fieldErrors.phone}>
          <input
            id="co-phone"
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
        {isDelivery && (
          <>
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
              <Field id="co-area" label="Area" error={fieldErrors.area}>
                <select
                  id="co-area"
                  className={inputClass}
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  aria-invalid={!!fieldErrors.area}
                >
                  <option value="">Choose your area</option>
                  {areas!.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.label || a.name}{a.fee != null ? ` (${money(a.fee)})` : ''}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field id="co-address" label="Delivery address" error={fieldErrors.address}>
              <textarea
                id="co-address"
                className={inputClass}
                rows={3}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                autoComplete="street-address"
                aria-invalid={!!fieldErrors.address}
              />
            </Field>
          </>
        )}
      </section>

      {accountOn && (onMyOrders || onSavedAddresses) && (
        <nav aria-label="Your account" className="flex flex-wrap gap-2" data-testid="account-links">
          {onMyOrders && accountOtp?.account?.orders && (
            <button type="button" className="rounded-md border px-3 py-2 text-sm font-medium" onClick={onMyOrders}>
              My orders
            </button>
          )}
          {onSavedAddresses && accountOtp?.account?.addresses && (
            <button type="button" className="rounded-md border px-3 py-2 text-sm font-medium" onClick={onSavedAddresses}>
              Saved addresses
            </button>
          )}
        </nav>
      )}

      <label className="flex items-center gap-2 rounded-lg border p-3 text-sm">
        <input
          type="checkbox"
          checked={loyalty}
          onChange={(e) => setLoyalty(e.target.checked)}
          className="h-5 w-5"
        />
        Earn points with this order
      </label>

      <section className="rounded-lg border p-3 text-sm">
        <h2 className="mb-1 text-sm font-medium text-muted-foreground">Payment</h2>
        <p className="font-medium">{isDelivery ? 'Cash on delivery' : 'Pay at the counter'}</p>
        <p className="text-xs text-muted-foreground">
          {isDelivery ? 'You pay the driver when your order arrives.' : 'You pay when you collect your order.'}
        </p>
      </section>

      {error && (
        <div role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {error.message}
        </div>
      )}

      <button
        type="submit"
        disabled={submitting || cartItems.length === 0}
        className="w-full rounded-md bg-primary py-3 font-medium text-primary-foreground disabled:opacity-50"
      >
        {submitting ? 'Placing order…' : 'Place order'}
      </button>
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
