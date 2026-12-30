import { useCallback, useEffect, useRef, useState } from 'react'
import { getPaidOnline } from '../lib/prepaid-api'

/**
 * Money already paid online on an open bill: undefined while it is being checked, null when it
 * could not be checked. A guest can pay at any moment, so it is asked again when the screen comes back.
 */
export function usePaidOnline(invoice: string | null, posProfile: string | undefined, table: string | null) {
  const [result, setResult] = useState<{ invoice: string; paid: number | null } | null>(null)
  const requestRef = useRef(0)

  /** Asks the server now. Resolves to null when it cannot say. */
  const check = useCallback(async (): Promise<number | null> => {
    if (!invoice) return null
    const request = ++requestRef.current
    let paid: number | null = null
    try {
      if (posProfile) paid = await getPaidOnline(invoice, posProfile, table)
    } catch (error) {
      console.error('Could not check the online payment', error)
    }
    if (request === requestRef.current) setResult({ invoice, paid })
    return paid
  }, [invoice, posProfile, table])

  const retry = useCallback(() => {
    setResult(null)
    void check()
  }, [check])

  useEffect(() => {
    if (!invoice || !posProfile) return
    void check()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      requestRef.current += 1
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [invoice, posProfile, check])

  return { paidOnline: result && result.invoice === invoice ? result.paid : undefined, check, retry }
}
