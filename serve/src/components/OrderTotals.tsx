import type { ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Alert, Button, cn } from '@ury/ui'
import { formatCurrency } from '@ury/core'
import { billDue } from '../lib/prepaid'
import { t } from '../i18n'

function Row({ label, amount, strong }: { label: ReactNode; amount: ReactNode; strong?: boolean }) {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between gap-4',
        strong ? 'text-lg font-semibold text-foreground' : 'text-sm text-muted-foreground'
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
  /** The open bill on the server, or null for a new order. */
  bill: { payable: number } | null
  /** Paid online on that bill: undefined while it is being checked, null when it could not be checked. */
  paidOnline: number | null | undefined
  /** The screen holds changes that were not sent yet, so `payable` is not the final amount. */
  hasChanges: boolean
  onRetry: () => void
}

/** The amounts above the main action: the total and, for an open bill, what is still to be paid. */
export function OrderTotals({ cartTotal, bill, paidOnline, hasChanges, onRetry }: OrderTotalsProps) {
  if (!bill) return <Row label={t('payment.total')} amount={formatCurrency(cartTotal)} strong />

  const total = hasChanges ? cartTotal : bill.payable
  const totalLabel = hasChanges ? t('paid_online.total_with_changes') : t('payment.total')

  if (paidOnline === undefined) {
    return (
      <div className="space-y-1" data-testid="order-totals">
        <Row label={totalLabel} amount={formatCurrency(total)} strong />
        <p className="text-sm text-muted-foreground" role="status">
          {t('paid_online.checking')}
        </p>
      </div>
    )
  }

  const due = billDue(bill.payable, paidOnline)
  if (due.state === 'unknown') {
    return (
      <div className="space-y-2" data-testid="order-totals">
        <Row label={totalLabel} amount={formatCurrency(total)} strong />
        <Alert variant="warning" icon={<AlertTriangle className="h-5 w-5" aria-hidden />}>
          <div className="flex items-center justify-between gap-3">
            <span>{t('paid_online.not_checked_help')}</span>
            <Button variant="outline" size="touch" className="shrink-0" onClick={onRetry}>
              {t('common.retry')}
            </Button>
          </div>
        </Alert>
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
      ) : (
        <Row label={t('paid_online.left_to_pay')} amount={formatCurrency(due.toCollect)} strong />
      )}
    </div>
  )
}
