import { formatCurrency } from '@ury/core'
import { billDue, tableDue } from '../lib/prepaid'
import type { OtherBill } from '../lib/prepaid-api'
import { t } from '../i18n'
import { Notice } from './Notice'

/** Says, on the menu and on the order, that the table has a bill besides this order, and what is left on it. */
export function OtherBillsNotice({
  bills,
  isNewOrder,
  onRetry,
  onOpenOrder,
}: {
  /** Undefined while they are read, null when that failed. */
  bills: OtherBill[] | null | undefined
  isNewOrder: boolean
  onRetry: () => void
  /** Opens the order that is now on the table. Left out while the page offers that elsewhere. */
  onOpenOrder?: () => void
}) {
  if (bills === undefined) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        {t('paid_online.checking_other_bills')}
      </p>
    )
  }
  if (bills === null) {
    return (
      <Notice tone="warning" action={{ label: t('common.retry'), onClick: onRetry }}>
        {t('paid_online.other_bill_unknown')}
      </Notice>
    )
  }
  if (!bills.length) return null
  const due = tableDue(bills)
  // The server starts a new bill only next to printed ones. It refuses a new order while another one is open.
  const isTaken = isNewOrder && bills.some((bill) => !bill.printed)
  return (
    <Notice
      tone="warning"
      action={isTaken && onOpenOrder ? { label: t('paid_online.open_order'), onClick: onOpenOrder } : undefined}
    >
      <strong className="block font-semibold">
        {isTaken
          ? t('paid_online.order_opened')
          : t('paid_online.other_bill', { left: formatCurrency(due.toCollect) })}
      </strong>
      {due.state === 'unknown' && <span className="block">{t('paid_online.not_checked_help')}</span>}
      {isTaken ? t('paid_online.order_opened_help') : isNewOrder && t('paid_online.starts_new_bill')}
    </Notice>
  )
}

/** The other open bills with their dishes. They are closed at the till, so there is nothing to change here. */
export function OtherBills({ bills }: { bills: OtherBill[] }) {
  return bills.map((bill) => {
    const due = billDue(bill.payable, bill.paidOnline)
    return (
      <section key={bill.invoiceName} className="border-b border-border pb-3" data-testid="other-bill">
        <h2 className="px-4 pb-1 pt-4 text-13 font-semibold text-muted-foreground">
          {bill.printed ? t('paid_online.printed_bill') : t('paid_online.open_bill')}
        </h2>
        {bill.lines === null ? (
          <p className="px-4 py-2 text-sm text-foreground">{t('paid_online.lines_failed')}</p>
        ) : (
          bill.lines.map((line) => (
            <div key={line.name} className="flex items-start gap-3 px-4 py-2 text-base text-foreground">
              <span className="w-7 shrink-0 font-semibold tabular-nums">{line.qty}</span>
              <span className="min-w-0 flex-1 break-words">{line.item_name}</span>
              <span className="shrink-0 tabular-nums">{formatCurrency(line.amount)}</span>
            </div>
          ))
        )}
        <div className="space-y-1 px-4 pt-1 text-base text-foreground">
          <Amount label={t('payment.total')} value={bill.payable} />
          {due.state === 'unknown' && <p>{t('paid_online.not_checked')}</p>}
          {due.paidOnline !== null && due.paidOnline > 0 && (
            <>
              <Amount label={t('paid_online.badge')} value={due.paidOnline} />
              <Amount
                label={due.state === 'over' ? t('paid_online.to_refund') : t('paid_online.left_to_pay')}
                value={due.state === 'over' ? due.toRefund : due.toCollect}
              />
            </>
          )}
        </div>
      </section>
    )
  })
}

function Amount({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between gap-4 font-semibold">
      <span>{label}</span>
      <span className="shrink-0 tabular-nums">{formatCurrency(value)}</span>
    </div>
  )
}
