import { useEffect } from 'react'
import { showToast } from '@ury/ui'
import { t } from '../i18n'
import {
  subscribeInvoicePrintResult,
  subscribeKotPrintFailed,
  type InvoicePrintCompleted,
  type InvoicePrintFailed,
} from '@ury/core'
import { clearBillPrintFailure, recordBillPrintFailure } from '../lib/bill-print-failures'
import { BILL_PRINT_RESULT_EVENT, type BillPrintResultDetail } from '../lib/bill-print-events'

/** Failure toasts stay up long enough to be read on a busy floor. */
const FAILED_TOAST_MS = 10000

const targetOf = (payload: { restaurant_table?: string | null; invoice: string }) =>
  payload.restaurant_table ? t('serve.table', { table: payload.restaurant_table }) : payload.invoice

export function billPrintFailedMessage(payload: InvoicePrintFailed): string {
  return t('serve.bill_failed_for', {
    target: targetOf(payload),
    reason: payload.reason || t('serve.printer_did_not_finish'),
  })
}

export function billPrintedMessage(payload: InvoicePrintCompleted): string {
  return t('serve.bill_printed_for', { target: targetOf(payload) })
}

function announce(detail: BillPrintResultDetail) {
  window.dispatchEvent(new CustomEvent<BillPrintResultDetail>(BILL_PRINT_RESULT_EVENT, { detail }))
}

/**
 * Reports how network (CUPS) bill print jobs end.
 *
 * - Failed / cancelled: error toast and an error icon on the table card (the server
 *   sends this event only to the user who printed). The table stays occupied.
 * - Completed: success toast naming the table; Tables and an open Order page refresh
 *   through BILL_PRINT_RESULT_EVENT.
 */
export default function PrintResultListener() {
  useEffect(() => {
    const onCompleted = (payload: InvoicePrintCompleted) => {
      if (!payload?.invoice) return
      clearBillPrintFailure(payload.restaurant_table, payload.invoice)
      showToast.success(billPrintedMessage(payload))
      announce({ invoice: payload.invoice, table: payload.restaurant_table, status: 'completed' })
    }
    const onFailed = (payload: InvoicePrintFailed) => {
      if (!payload?.invoice) return
      showToast.error(billPrintFailedMessage(payload), { autoClose: FAILED_TOAST_MS })
      recordBillPrintFailure({
        invoice: payload.invoice,
        table: payload.restaurant_table ?? null,
        reason: payload.reason || t('serve.printer_did_not_finish'),
      })
      announce({ invoice: payload.invoice, table: payload.restaurant_table, status: 'failed' })
    }
    return subscribeInvoicePrintResult(onCompleted, onFailed)
  }, [])

  useEffect(
    () => subscribeKotPrintFailed(({ message }) => showToast.error(message, { autoClose: FAILED_TOAST_MS })),
    []
  )

  return null
}
