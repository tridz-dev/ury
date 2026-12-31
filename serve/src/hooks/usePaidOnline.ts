import { useCallback, useEffect, useRef, useState } from 'react'
import { getBillTotals, getOtherOpenBills, type BillTotals, type OtherBill } from '../lib/prepaid-api'
import { useAutoRefresh } from './useAutoRefresh'

/**
 * The amounts of an open bill: undefined while they are being checked, null when they could not be checked.
 * A guest can pay, or the till can give a discount, at any moment, so they are asked for again and again.
 * `tables` are the tables of the order, to find the other bills open on them. There can be one without an order:
 * a printed bill that is not paid yet.
 */
export function usePaidOnline(invoice: string | null, posProfile: string | undefined, tables: string[]) {
  const [result, setResult] = useState<{ invoice: string; totals: BillTotals | null } | null>(null)
  const [others, setOthers] = useState<{ key: string; bills: OtherBill[] | null } | null>(null)
  // The number of the last request, and of the newest one that answered. An answer counts when nothing newer
  // came before it, so a slow check is still used when the next one has already started.
  const requestRef = useRef(0)
  const answeredRef = useRef(0)
  const otherRequestRef = useRef(0)
  const otherAnsweredRef = useRef(0)
  const tableKey = tables.join(',')
  const othersKey = `${invoice ?? ''}|${tableKey}`
  const table = tables[0] ?? null

  /** Asks the server now. Resolves to null when it cannot say. */
  const check = useCallback(async (): Promise<BillTotals | null> => {
    if (!invoice) return null
    const request = ++requestRef.current
    let totals: BillTotals | null = null
    try {
      if (posProfile) totals = await getBillTotals(invoice, posProfile, table)
    } catch (error) {
      console.error('Could not check the online payment', error)
    }
    if (request > answeredRef.current) {
      answeredRef.current = request
      setResult({ invoice, totals })
    }
    return totals
  }, [invoice, posProfile, table])

  const checkOthers = useCallback(async () => {
    if (!tableKey || !posProfile) return
    const request = ++otherRequestRef.current
    const bills = await getOtherOpenBills(tableKey.split(','), invoice, posProfile).catch((error) => {
      console.error('Could not check the other bills of the table', error)
      return null
    })
    if (request <= otherAnsweredRef.current) return
    otherAnsweredRef.current = request
    setOthers({ key: othersKey, bills })
  }, [invoice, posProfile, tableKey, othersKey])

  const refresh = useCallback(() => {
    void check()
    void checkOthers()
  }, [check, checkOthers])

  const retry = useCallback(() => {
    setResult(null)
    setOthers(null)
    refresh()
  }, [refresh])

  const enabled = Boolean(posProfile && (invoice || tableKey))
  useEffect(() => {
    if (!enabled) return
    refresh()
    return () => {
      // What is still under way is about another bill.
      answeredRef.current = requestRef.current
      otherAnsweredRef.current = otherRequestRef.current
    }
  }, [enabled, refresh])
  useAutoRefresh(refresh, enabled)

  return {
    totals: result?.invoice === invoice ? result.totals : undefined,
    /** The other bills open on the table: undefined while they are read, null when that failed. */
    otherBills: others?.key === othersKey ? others.bills : undefined,
    check,
    retry,
  }
}
