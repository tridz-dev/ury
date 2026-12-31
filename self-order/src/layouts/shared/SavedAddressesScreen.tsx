import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { PortalOtp } from '../../lib/api'
import { deleteAddress, listAddresses, saveAddress } from '../../lib/account'
import { mapAccountError } from '../../lib/accountErrors'
import { isDefaultAddress, MAX_SAVED_ADDRESSES, type SavedAddress } from '../../lib/accountTypes'
import { useI18n } from '../../i18n'
import type { VerifiedAccount } from './AccountGate'

interface Props {
  otp: PortalOtp
  verified: VerifiedAccount
  /** Delivery areas from the portal context; free text when none. */
  areas?: { name: string; label?: string; fee?: number }[]
  onExpired: () => void
}

interface ListResult {
  addresses?: SavedAddress[]
}

function SavedAddressesScreen({ otp, verified, areas, onExpired }: Props) {
  const { t, message } = useI18n()
  const [list, setList] = useState<SavedAddress[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [area, setArea] = useState('')
  const [address, setAddress] = useState('')
  const [makeDefault, setMakeDefault] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const alive = useRef(true)
  const hasAreas = !!areas && areas.length > 0

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const fail = useCallback(
    (err: unknown): string | null => {
      const mapped = mapAccountError(err)
      if (mapped.kind === 'auth') {
        onExpired()
        return null
      }
      return mapped.kind === 'refused' ? t('addresses.refused') : (message(mapped.message) ?? t('error.generic'))
    },
    // `t` and `message` only change with the page language, which is fixed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onExpired],
  )

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const res = await listAddresses<ListResult>(otp, verified.phone, verified.token)
      if (alive.current) setList(res?.addresses ?? [])
    } catch (err) {
      const text = fail(err)
      if (alive.current && text) setLoadError(text)
    }
  }, [otp, verified.phone, verified.token, fail])

  useEffect(() => {
    load()
  }, [load])

  async function run(op: () => Promise<ListResult>, after?: () => void) {
    if (busy) return
    setBusy(true)
    setActionError(null)
    try {
      const res = await op()
      if (!alive.current) return
      if (res?.addresses) setList(res.addresses)
      else await load()
      after?.()
    } catch (err) {
      const text = fail(err)
      if (alive.current && text) setActionError(text)
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  function submitNew(event: FormEvent) {
    event.preventDefault()
    const text = address.trim()
    if (!text) {
      setFormError(t('addresses.enter'))
      return
    }
    if (hasAreas && !area) {
      setFormError(t('addresses.chooseArea'))
      return
    }
    setFormError(null)
    run(
      () =>
        saveAddress<ListResult>(otp, verified.phone, verified.token, {
          address: text,
          address_label: label.trim(),
          area,
          is_default: makeDefault ? 1 : 0,
        }),
      () => {
        setAdding(false)
        setLabel('')
        setArea('')
        setAddress('')
        setMakeDefault(false)
      },
    )
  }

  function setDefault(a: SavedAddress) {
    run(() =>
      saveAddress<ListResult>(otp, verified.phone, verified.token, {
        name: a.name,
        address: a.address,
        address_label: a.address_label ?? '',
        area: a.area ?? '',
        postcode: a.postcode ?? '',
        notes: a.notes ?? '',
        is_default: 1,
      }),
    )
  }

  function remove(a: SavedAddress) {
    run(
      () => deleteAddress<ListResult>(otp, verified.phone, verified.token, a.name),
      () => setConfirming(null),
    )
  }

  if (loadError) {
    return (
      <div className="space-y-3 rounded-lg border p-3 text-sm" data-testid="addresses-error">
        <p role="alert" className="text-destructive">
          {loadError}
        </p>
        <button className="rounded-md border px-3 py-2 font-medium" onClick={load}>
          {t('ordering.error.retry')}
        </button>
      </div>
    )
  }
  if (!list) return <p className="py-8 text-center text-sm text-muted-foreground">{t('addresses.loading')}</p>

  const full = list.length >= MAX_SAVED_ADDRESSES
  const inputClass = 'w-full rounded-md border bg-background px-3 py-3 text-base'
  const canSave = !!otp.account?.save_address

  return (
    <div className="space-y-3">
      {list.length === 0 && !adding && (
        <p className="rounded-lg border p-4 text-center text-sm text-muted-foreground" data-testid="addresses-empty">
          {t('addresses.empty')}
        </p>
      )}

      <ul className="space-y-3" data-testid="addresses-list">
        {list.map((a) => (
          <li key={a.name} className="space-y-2 rounded-lg border p-3 text-sm" data-testid="address-row">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold">{a.address_label || t('addresses.address')}</div>
                {a.area && <div className="text-xs text-muted-foreground">{a.area}</div>}
              </div>
              {isDefaultAddress(a) && (
                <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium" data-testid="address-default">
                  {t('addresses.default')}
                </span>
              )}
            </div>
            <p className="whitespace-pre-line break-words">{a.address}</p>
            {confirming === a.name ? (
              <div className="space-y-2 rounded-md bg-muted p-2" role="group" aria-label={t('addresses.deleteConfirm')} data-testid="delete-confirm">
                <p className="font-medium">{t('addresses.deleteQuestion')}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    className="rounded-md bg-destructive px-3 py-2 font-medium text-destructive-foreground disabled:opacity-50"
                    disabled={busy}
                    onClick={() => remove(a)}
                  >
                    {t('addresses.deleteYes')}
                  </button>
                  <button className="rounded-md border px-3 py-2 font-medium" disabled={busy} onClick={() => setConfirming(null)}>
                    {t('addresses.keep')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {canSave && !isDefaultAddress(a) && (
                  <button className="rounded-md border px-3 py-2 font-medium disabled:opacity-50" disabled={busy} onClick={() => setDefault(a)}>
                    {t('addresses.makeDefault')}
                  </button>
                )}
                {otp.account?.delete_address && (
                  <button
                    className="rounded-md border border-destructive px-3 py-2 font-medium text-destructive disabled:opacity-50"
                    disabled={busy}
                    onClick={() => setConfirming(a.name)}
                  >
                    {t('addresses.delete')}
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      {actionError && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {actionError}
        </p>
      )}

      {canSave &&
        (adding ? (
          <form onSubmit={submitNew} noValidate className="space-y-3 rounded-lg border p-3" aria-label={t('addresses.new')}>
            <h2 className="text-sm font-medium text-muted-foreground">{t('addresses.new')}</h2>
            <div>
              <label htmlFor="addr-label" className="mb-1 block text-sm font-medium">
                {t('addresses.label')}
              </label>
              <input id="addr-label" className={inputClass} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('addresses.labelHint')} />
            </div>
            {hasAreas && (
              <div>
                <label htmlFor="addr-area" className="mb-1 block text-sm font-medium">
                  {t('checkout.address.area')}
                </label>
                <select id="addr-area" className={inputClass} value={area} onChange={(e) => setArea(e.target.value)}>
                  <option value="">{t('checkout.address.area_choose')}</option>
                  {areas!.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.label || a.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label htmlFor="addr-text" className="mb-1 block text-sm font-medium">
                {t('addresses.address')}
              </label>
              <textarea id="addr-text" className={inputClass} rows={3} value={address} onChange={(e) => setAddress(e.target.value)} />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-5 w-5" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
              {t('addresses.useDefault')}
            </label>
            {formError && (
              <p role="alert" className="text-xs text-destructive">
                {formError}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy} className="rounded-md bg-primary px-4 py-3 font-medium text-primary-foreground disabled:opacity-50">
                {busy ? t('addresses.saving') : t('addresses.save')}
              </button>
              <button type="button" className="rounded-md border px-4 py-3 font-medium" onClick={() => setAdding(false)}>
                {t('addresses.cancel')}
              </button>
            </div>
          </form>
        ) : full ? (
          <p className="text-center text-xs text-muted-foreground" data-testid="addresses-full">
            {t('addresses.full', { n: MAX_SAVED_ADDRESSES })}
          </p>
        ) : (
          <button className="w-full rounded-md bg-primary py-3 font-medium text-primary-foreground" onClick={() => setAdding(true)}>
            {t('addresses.add')}
          </button>
        ))}
    </div>
  )
}

export default SavedAddressesScreen
