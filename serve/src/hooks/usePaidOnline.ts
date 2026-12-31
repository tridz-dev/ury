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
  const requestRef = useRef(0)
  const otherRequestRef = useRef(0)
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
    if (request === requestRef.current) setResult({ invoice, totals })
    return totals
  }, [invoice, posProfile, table])

  const checkOthers = useCallback(async () => {
    if (!tableKey || !posProfile) return
    const request = ++otherRequestRef.current
    const bills = await getOtherOpenBills(tableKey.split(','), invoice, posProfile).catch((error) => {
      console.error('Could not check the other bills of the table', error)
      return null
    })
    if (request === otherRequestRef.current) setOthers({ key: othersKey, bills })
  }, [invoice, posProfile, tableKey, othersKey])

  const refresh = useCallback(() => {
    void check()
    void checkOthers()
  }, [check, checkOthers])

  const retry = useCallback(() => {
    setResult(null)
    refresh()
  }, [refresh])

  const enabled = Boolean(posProfile && (invoice || tableKey))
  useEffect(() => {
    if (!enabled) return
    refresh()
    return () => {
      requestRef.current += 1
      otherRequestRef.current += 1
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
