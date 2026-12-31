import type { ReactNode } from 'react'
import { cn } from '@ury/ui'
import { formatCurrency } from '@ury/core'
import { billDue, tableDue } from '../lib/prepaid'
import type { BillTotals, OtherBill } from '../lib/prepaid-api'
import { t } from '../i18n'
import { Notice } from './Notice'

function Row({ label, amount, strong }: { label: ReactNode; amount: ReactNode; strong?: boolean }) {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between gap-4',
        strong ? 'text-lg font-semibold text-foreground' : 'text-base text-muted-foreground'
      )}
    >
      <span>{label}</span>
      <span className="shrink-0 tabular-nums">{amount}</span>
    </div>
  )
}

export interface OrderTotalsProps {
  /** The order as it stands on this screen, with what was not sent yet. */
  cartTotal: number
  /** The open bill as this screen last read it, or null for a new order. */
  bill: { payable: number } | null
  /** That bill on the server now: undefined while it is being checked, null when it could not be checked. */
  totals: BillTotals | null | undefined
  /** The other bills open on this table. */
  otherBills?: OtherBill[] | null
  /** They are not read yet, so it is not known what is left on the table. */
  isCheckingOthers?: boolean
  /** The screen holds changes that were not sent yet, so `payable` is not the final amount. */
  hasChanges: boolean
  onRetry: () => void
}

/** The amounts above the main action: the total and, for an open bill, what is still to be paid. */
export function OrderTotals(props: OrderTotalsProps) {
  const { bill, totals, otherBills, hasChanges } = props
  if (!bill || !otherBills?.length || hasChanges) return <BillAmounts {...props} />
  const table = tableDue([
    { payable: totals?.payable ?? bill.payable, paidOnline: totals === undefined ? undefined : (totals?.paidOnline ?? null) },
    ...otherBills,
  ])
  return (
    <div className="space-y-1">
      <BillAmounts {...props} />
      <Row label={t('paid_online.table_left')} amount={formatCurrency(table.toCollect)} strong />
    </div>
  )
}

function BillAmounts({ cartTotal, bill, totals, isCheckingOthers, hasChanges, onRetry }: OrderTotalsProps) {
  if (!bill) return <Row label={t('payment.total')} amount={formatCurrency(cartTotal)} strong />

  const payable = totals?.payable ?? bill.payable
  const total = hasChanges ? cartTotal : payable
  const totalLabel = hasChanges ? t('paid_online.total_with_changes') : t('payment.total')

  if (totals === undefined) {
    return (
      <div className="space-y-1" data-testid="order-totals">
        <Row label={totalLabel} amount={formatCurrency(total)} strong />
        <p className="text-sm text-muted-foreground" role="status">
          {t('paid_online.checking')}
        </p>
      </div>
    )
  }

  const due = billDue(payable, totals?.paidOnline)
  if (due.state === 'unknown') {
    return (
      <div className="space-y-2" data-testid="order-totals">
        <Row label={totalLabel} amount={formatCurrency(total)} strong />
        <Notice tone="warning" action={{ label: t('common.retry'), onClick: onRetry }}>
          {t('paid_online.not_checked_help')}
        </Notice>
      </div>
    )
  }
  if (due.state === 'none') return <Row label={totalLabel} amount={formatCurrency(total)} strong />

  return (
    <div className="space-y-1" data-testid="order-totals">
      <Row label={totalLabel} amount={formatCurrency(total)} strong={hasChanges} />
      <Row label={t('paid_online.badge')} amount={formatCurrency(due.paidOnline)} />
      {hasChanges ? (
        <p className="text-sm text-foreground">{t('paid_online.edit_warning')}</p>
      ) : due.state === 'over' ? (
        <>
          <Row label={t('paid_online.to_refund')} amount={formatCurrency(due.toRefund)} strong />
          <p className="text-sm text-foreground">{t('paid_online.refund_first')}</p>
        </>
      ) : isCheckingOthers ? null : (
        <Row label={t('paid_online.left_to_pay')} amount={formatCurrency(due.toCollect)} strong />
      )}
    </div>
  )
}
