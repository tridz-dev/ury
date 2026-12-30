import { useEffect, useRef, useState } from 'react'
import { fetchQuote, type QuoteRequest, type QuoteResponse } from '../lib/checkoutQuote'

export interface CheckoutQuoteState {
  quote: QuoteResponse | null
  loading: boolean
  error: boolean
}

/**
 * Re-quotes on every change of the request, debounced, and keeps only the
 * answer to the latest request (last write wins). Without an endpoint it
 * stays empty and the checkout shows the menu-price preview.
 */
export function useCheckoutQuote(
  endpoint: string | null | undefined,
  session: string | null | undefined,
  request: QuoteRequest | null,
  debounceMs = 300,
): CheckoutQuoteState {
  const [state, setState] = useState<CheckoutQuoteState>({ quote: null, loading: false, error: false })
  const seq = useRef(0)
  const key = request ? JSON.stringify(request) : ''

  useEffect(() => {
    if (!endpoint || !session || !request) return
    const mine = ++seq.current
    setState((s) => ({ ...s, loading: true }))
    const timer = setTimeout(() => {
      fetchQuote(endpoint, session, request).then(
        (quote) => {
          if (mine === seq.current) setState({ quote, loading: false, error: false })
        },
        () => {
          if (mine === seq.current) setState((s) => ({ ...s, loading: false, error: true }))
        },
      )
    }, debounceMs)
    return () => clearTimeout(timer)
    // The serialised request is the dependency; the object identity is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint, session, key, debounceMs])

  return state
}
