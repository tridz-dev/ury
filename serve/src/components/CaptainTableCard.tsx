import { ArrowRightLeft, Link2, Unlink, UserRound } from 'lucide-react'
import { Badge, cn } from '@ury/ui'
import { formatCurrency } from '@ury/core'
import type { Table } from '../lib/table-api'
import type { ActiveTableOrder, TableBill } from '../lib/captain-table-api'
import { billDue, tableDue } from '../lib/prepaid'
import { t } from '../i18n'
import { formatElapsedMinutes, minutesSinceTableTime, resolveAttentionThresholdMinutes } from '../lib/table-attention'
import { ActionMenu, type ActionMenuItem } from './ActionMenu'

export type CaptainTableOwnership = 'free' | 'mine' | 'other' | 'occupied-unknown'

export interface CaptainTableCardProps {
  table: Table
  order?: ActiveTableOrder
  ownership: CaptainTableOwnership
  ownerName?: string
  /** Names of other tables merged into this one's cluster (excludes `table.name` itself). */
  mergePartners?: string[]
  onTap: () => void
  /** Per-branch attention threshold in minutes from the cached POS Profile (`posProfile.tableAttention`). Positive minutes only — anything else renders no badge. */
  attentionThresholdMinutes?: number | null
  /** Server-anchored "now" (epoch ms) for elapsed-time math; falls back to the device clock while unset. */
  serverNowMs?: number
  menuOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
  onMerge?: () => void
  onUnmerge?: () => void
  onTransferTable?: () => void
  onTransferCaptain?: () => void
  showCaptainTransfer?: boolean
  canUnmerge?: boolean
  /** Why the last bill print for this table failed. */
  printError?: string | null
  /** Dishes typed here that the kitchen does not have. */
  hasUnsent?: boolean
}

/**
 * One table. The fill says free or taken and the words say the rest: what is still to be paid, how long the
 * table has been open, and only what needs a look. A free table is short and quiet.
 */
export default function CaptainTableCard({
  table,
  order,
  ownership,
  ownerName,
  mergePartners = [],
  onTap,
  attentionThresholdMinutes,
  serverNowMs,
  menuOpen = false,
  onMenuOpenChange,
  onMerge,
  onUnmerge,
  onTransferTable,
  onTransferCaptain,
  showCaptainTransfer = false,
  canUnmerge = false,
  printError,
  hasUnsent = false,
}: CaptainTableCardProps) {
  const isOccupied = table.occupied === 1
  const isBilled = Boolean(order?.invoicePrinted)
  const minutesOpen = isOccupied
    ? minutesSinceTableTime(table.latest_invoice_time, serverNowMs ?? Date.now())
    : null
  const threshold = resolveAttentionThresholdMinutes(attentionThresholdMinutes)
  const needsAttention = isOccupied && threshold !== null && minutesOpen !== null && minutesOpen >= threshold
  // A printed bill can still be open on a table that is free again: its amount shows as well.
  const bills: TableBill[] = order ? [order, ...(order.otherBills ?? [])] : []
  const due = bills.length > 0 ? tableDue(bills) : null
  const owner = ownership === 'mine' ? t('serve.you') : ownerName
  const facts = isOccupied ? [formatElapsedMinutes(minutesOpen), owner].filter(Boolean).join(' · ') || t('serve.occupied') : ''
  const seats = typeof table.no_of_seats === 'number' ? t('serve.seats', { n: table.no_of_seats }) : t('serve.free')

  const actions: Array<ActionMenuItem | false | undefined> = [
    onMerge && { key: 'merge', label: t('serve.merge_tables'), icon: Link2, onSelect: onMerge },
    isOccupied &&
      onTransferTable && {
        key: 'table',
        label: t('serve.transfer_table'),
        icon: ArrowRightLeft,
        onSelect: onTransferTable,
      },
    isOccupied &&
      showCaptainTransfer &&
      onTransferCaptain && {
        key: 'captain',
        label: t('serve.transfer_captain'),
        icon: UserRound,
        onSelect: onTransferCaptain,
      },
    !isOccupied &&
      canUnmerge &&
      onUnmerge && { key: 'unmerge', label: t('serve.unmerge_tables'), icon: Unlink, onSelect: onUnmerge },
  ]
  const status = isBilled ? t('serve.bill_printed') : isOccupied || order ? t('serve.occupied') : t('serve.free')

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={[table.name, status, hasUnsent && t('serve.unsent_badge')].filter(Boolean).join(', ')}
      onClick={onTap}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onTap()
        }
      }}
      className={cn(
        'relative flex min-h-[4.5rem] w-full cursor-pointer flex-col gap-1 rounded-lg border border-border p-3 text-start text-foreground',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:brightness-95',
        isBilled ? 'bg-primary-tint' : isOccupied || order ? 'bg-warning-tint' : 'bg-card',
        menuOpen ? 'z-20' : 'z-0'
      )}
    >
      <div className="flex items-start justify-between gap-1">
        <div className="min-w-0 flex-1">
          <p className="break-words text-xl font-semibold leading-tight" title={table.name}>
            {table.name}
          </p>
          {mergePartners.length > 0 ? (
            <p className="break-words text-13">{t('serve.with_tables', { tables: mergePartners.join(', ') })}</p>
          ) : (
            !isOccupied && !order && <p className="text-13 text-muted-foreground">{seats}</p>
          )}
        </div>
        {onMenuOpenChange && (
          <div className="-me-2 -mt-2">
            <ActionMenu
              label={t('serve.table_actions')}
              items={actions.filter((item): item is ActionMenuItem => Boolean(item))}
              open={menuOpen}
              onOpenChange={onMenuOpenChange}
            />
          </div>
        )}
      </div>

      {due && (
        <p className="text-lg font-semibold tabular-nums">
          {formatCurrency(due.state === 'over' ? due.toRefund : due.toCollect)}
          {(due.state === 'part' || due.state === 'over') && (
            <span className="ms-1.5 text-13 font-normal">
              {due.state === 'over' ? t('serve.to_refund_short') : t('serve.left_to_pay_short')}
            </span>
          )}
        </p>
      )}
      {bills.length > 1 && (
        <ul className="text-13" aria-label={t('serve.open_bills', { n: bills.length })}>
          {bills.map((bill) => (
            <li key={bill.invoiceName} className="flex flex-wrap items-baseline justify-between gap-x-2">
              <BillLine bill={bill} />
            </li>
          ))}
        </ul>
      )}
      {facts && <p className="break-words text-13">{facts}</p>}

      {(hasUnsent || needsAttention || isBilled || (due && due.state !== 'none')) && (
        <div className="mt-1 flex flex-wrap gap-1">
          {hasUnsent && <CardBadge variant="tagWarning">{t('serve.unsent_badge')}</CardBadge>}
          {needsAttention && <CardBadge variant="tagDestructive">{t('serve.needs_attention')}</CardBadge>}
          {isBilled && <CardBadge variant="tagAccent">{t('serve.bill_printed')}</CardBadge>}
          {due?.state === 'part' && <CardBadge variant="tagSuccess">{t('paid_online.part_badge')}</CardBadge>}
          {(due?.state === 'covered' || due?.state === 'over') && (
            <CardBadge variant="tagSuccess">{t('paid_online.badge')}</CardBadge>
          )}
          {due?.state === 'checking' && <CardBadge variant="tagWarning">{t('paid_online.checking')}</CardBadge>}
          {due?.state === 'unknown' && (
            <CardBadge variant="tagWarning">{t('paid_online.not_checked')}</CardBadge>
          )}
        </div>
      )}
      {printError && (
        <p className="text-sm font-medium text-destructive">{t('serve.bill_not_printed', { reason: printError })}</p>
      )}
    </div>
  )
}

/** One of several open bills: what is left on it, and why. */
function BillLine({ bill }: { bill: TableBill }) {
  const due = billDue(bill.payable, bill.paidOnline)
  const words = {
    over: t('serve.to_refund_short'),
    covered: t('paid_online.badge'),
    part: t('serve.left_to_pay_short'),
    none: t('serve.not_paid'),
    unknown: bill.paidOnline === undefined ? t('paid_online.checking') : t('paid_online.not_checked'),
  }
  return (
    <>
      <span className="font-semibold tabular-nums">
        {formatCurrency(due.state === 'over' ? due.toRefund : (due.toCollect ?? bill.payable))}
      </span>
      <span>{words[due.state]}</span>
    </>
  )
}

/** On a filled card the badge needs its own light ground; long words wrap instead of being cut. */
function CardBadge({
  variant,
  children,
}: {
  variant: 'tagSuccess' | 'tagWarning' | 'tagDestructive' | 'tagAccent'
  children: string
}) {
  return (
    <Badge variant={variant} className="h-auto min-h-6 whitespace-normal bg-card px-2 py-0.5 text-start text-13 font-semibold">
      {children}
    </Badge>
  )
}
