import { useEffect, useRef, useState } from 'react'
import type { PortalOtp } from '../../lib/api'
import { listAddresses } from '../../lib/account'
import { mapAccountError } from '../../lib/accountErrors'
import { isDefaultAddress, type SavedAddress } from '../../lib/accountTypes'

interface Props {
  otp: PortalOtp
  phone: string
  token: string
  /** True when the address field is still empty: the default address is then filled in once. */
  fillDefault: boolean
  onPick: (a: SavedAddress) => void
  onExpired: () => void
}

/**
 * Delivery checkout picker for the verified phone's saved addresses. It stays
 * out of the way: nothing is shown while loading, when there are none, or when
 * the list cannot be read (the form simply stays free text).
 */
function SavedAddressPicker({ otp, phone, token, fillDefault, onPick, onExpired }: Props) {
  const [list, setList] = useState<SavedAddress[]>([])
  const [value, setValue] = useState('')
  const filled = useRef(false)
  const method = otp.account?.addresses

  useEffect(() => {
    if (!method) return
    let live = true
    listAddresses<{ addresses?: SavedAddress[] }>(otp, phone, token)
      .then((res) => {
        if (!live) return
        const rows = res?.addresses ?? []
        setList(rows)
        const def = rows.find(isDefaultAddress)
        if (def && fillDefault && !filled.current) {
          filled.current = true
          setValue(def.name)
          onPick(def)
        }
      })
      .catch((err) => {
        if (live && mapAccountError(err).kind === 'auth') onExpired()
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method, phone, token])

  if (list.length === 0) return null
  return (
    <div>
      <label htmlFor="co-saved" className="mb-1 block text-sm font-medium">
        Saved addresses
      </label>
      <select
        id="co-saved"
        className="w-full rounded-md border bg-background px-3 py-3 text-base"
        value={value}
        onChange={(e) => {
          setValue(e.target.value)
          const a = list.find((x) => x.name === e.target.value)
          if (a) onPick(a)
        }}
      >
        <option value="">Choose a saved address</option>
        {list.map((a) => (
          <option key={a.name} value={a.name}>
            {(a.address_label || a.area || 'Address') + ': ' + a.address.replace(/\s+/g, ' ').slice(0, 40)}
          </option>
        ))}
      </select>
    </div>
  )
}

export default SavedAddressPicker
