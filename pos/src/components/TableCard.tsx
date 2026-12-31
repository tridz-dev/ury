import { Clock, Loader2 } from 'lucide-react';
import { Badge, Button, cn } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import type { Table, TableReservation } from '../lib/table-api';
import TableActionsMenu from './TableActionsMenu';
import { isReservationLockWindowActive } from '../lib/table-utils';
import { tableNeedsAttention } from '../lib/table-attention';
import { getActiveLanguage, t } from '../i18n';

/** An unpaid bill on a table, as the order lists give it. */
export interface TableBill {
  name: string;
  amount: number;
  /** A printed bill no longer holds its table, so the table itself reads as free. */
  printed: boolean;
  paidOnline: number;
}

/** One thin border everywhere: the fill and the words say what state a table is in. */
export const TABLE_STATE_STYLES = {
  available: 'border-border bg-card',
  occupied: 'border-warning-tint-border bg-warning-tint',
  billPrinted: 'border-primary-tint-border bg-primary-tint',
  reserved: 'border-border bg-card',
} as const;

/** `latest_invoice_time` is a bare time of day; a full date and time is accepted too. */
function toDate(value: string | null | undefined, today: number): Date | null {
  if (!value) return null;
  const bare = /^(\d{1,2}):(\d{2})/.exec(value);
  const date = bare ? new Date(today) : new Date(value.replace(' ', 'T'));
  if (bare) date.setHours(Number(bare[1]), Number(bare[2]), 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}

const formatTime = (date: Date) => date.toLocaleTimeString(getActiveLanguage(), { hour: 'numeric', minute: '2-digit' });

/** A time as the screen's language writes it, for the reservation messages shown beside the cards. */
export function formatClockTime(value: string | null | undefined): string {
  const date = toDate(value, Date.now());
  return date ? formatTime(date) : '';
}

/** A time of day well ahead of now was yesterday: tables stay taken past midnight. A small lead is clock drift. */
function minutesSeated(since: Date, nowMs: number): number {
  const minutes = Math.floor((nowMs - since.getTime()) / 60_000);
  return minutes < -60 ? minutes + 24 * 60 : Math.max(0, minutes);
}

interface TableCardProps {
  table: Table;
  isReserved?: boolean;
  upcomingReservation?: TableReservation | null;
  activeReservation?: TableReservation | null;
  reservationEnabled?: boolean;
  /** "T8 + T9" for a merged group, which is one card. */
  mergeGroupLabel?: string;
  /** Why the last tap did not open the table. */
  notice?: string;
  className?: string;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onMerge: () => void;
  onUnmerge: () => void;
  onTransferTable?: () => void;
  onTransferCaptain?: () => void;
  showCaptainTransfer?: boolean;
  onNavigate: () => void;
  /** Without it (a role that takes no table orders) the card itself is not a button. */
  canOpen?: boolean;
  /** Unpaid bills on this table or its merged group. */
  bills?: TableBill[];
  /** The bills were read and there is none, although the table is marked occupied. */
  noOrder?: boolean;
  /** Omit for a role that takes no payments. A call without a bill looks it up first. */
  onPay?: (bill?: TableBill) => void;
  /** The POS profile hides amounts from this role. */
  hideAmounts?: boolean;
  onPrint: () => void;
  isPrinting: boolean;
  onReserve?: () => void;
  /**
   * Per-branch attention threshold in minutes, from the cached POS Profile's
   * `tableAttention`. `null`/omitted disables the badge entirely.
   */
  attentionThresholdMinutes?: number | null;
  /**
   * `serverNow - Date.now()` from a one-shot server-time fetch, so elapsed
   * math lines up with `latest_invoice_time`'s site timezone. Defaults to 0
   * (device clock) when unavailable.
   */
  serverTimeOffsetMs?: number;
  /**
   * Server-anchored current time in ms, re-ticked by the page at least every
   * 30 s and on visibility resume. Falls back to the device clock at render
   * time when omitted.
   */
  nowMs?: number;
}

const TableCard = ({
  table,
  isReserved = false,
  activeReservation = null,
  reservationEnabled = true,
  mergeGroupLabel,
  notice,
  className,
  menuOpen,
  onMenuOpenChange,
  onMerge,
  onUnmerge,
  onTransferTable,
  onTransferCaptain,
  showCaptainTransfer = false,
  onNavigate,
  canOpen = true,
  bills = [],
  noOrder = false,
  onPay,
  hideAmounts = false,
  onPrint,
  isPrinting,
  onReserve,
  attentionThresholdMinutes = null,
  serverTimeOffsetMs = 0,
  nowMs,
}: TableCardProps) => {
  const isOccupied = table.occupied === 1;
  const hasPrintedBill = bills.some((bill) => bill.printed);
  const isLockedByReservation =
    isReserved &&
    !!activeReservation &&
    (activeReservation.is_lock_window_active || isReservationLockWindowActive(activeReservation)) &&
    activeReservation.status === 'Confirmed';

  // When the page supplies `nowMs` it is already server-anchored (device tick
  // plus offset); a standalone card falls back to its own device clock plus
  // whatever offset it was given.
  const attentionNowMs = nowMs ?? Date.now() + serverTimeOffsetMs;
  const needsAttention = tableNeedsAttention(table, attentionThresholdMinutes, attentionNowMs);

  const seatedAt = isOccupied ? toDate(table.latest_invoice_time, attentionNowMs) : null;
  const reservedAt = isLockedByReservation ? toDate(activeReservation?.reserved_at, attentionNowMs) : null;
  const total = bills.reduce((sum, bill) => sum + bill.amount, 0);
  const paidOnline = bills.some((bill) => bill.paidOnline > 0);

  // One pay button per bill, so a tap never pays a bill the cashier did not choose.
  const payable: (TableBill | undefined)[] = bills.length ? bills : isOccupied && !noOrder ? [undefined] : [];
  const payLabel = (bill?: TableBill) => {
    if (!bill) return t('tables.pay');
    const left = bill.amount - bill.paidOnline;
    if (bill.paidOnline > 0 && left <= 0) return t('paid_online.close_bill');
    if (!hideAmounts && (bills.length > 1 || bill.paidOnline > 0)) {
      return t('payment.pay_button', { amount: formatCurrency(left) });
    }
    return t('tables.pay');
  };

  const title = mergeGroupLabel ?? table.name;
  const isFree = !isOccupied && !hasPrintedBill && !isLockedByReservation;
  const reserved = reservedAt ? `${t('tables.reserved_badge')} ${formatTime(reservedAt)}` : t('tables.reserved_badge');
  const badges = [
    isOccupied && { key: 'occupied', label: t('tables.occupied'), variant: 'warning' as const },
    hasPrintedBill && { key: 'printed', label: t('tables.bill_printed'), variant: 'info' as const },
    isLockedByReservation && { key: 'reserved', label: reserved, variant: 'outline' as const },
    paidOnline && { key: 'paid', label: t('paid_online.badge'), variant: 'success' as const },
    table.is_take_away === 1 && { key: 'takeaway', label: t('pos_ui.take_away'), variant: 'outline' as const },
  ].filter((badge) => !!badge);
  const stateText = isFree ? t('tables.available') : badges.map((badge) => badge.label).join(', ');
  const seats =
    typeof table.no_of_seats === 'number' ? t('reservations.seats', { count: table.no_of_seats }) : null;
  const showPay = Boolean(onPay) && payable.length > 0;
  const showPrint = isOccupied && !noOrder;

  return (
    <div
      role="group"
      aria-label={title}
      className={cn(
        'relative flex flex-col gap-2 rounded-lg border p-3 shadow-sm',
        isFree && 'min-h-[4.5rem] justify-center py-1',
        isOccupied
          ? TABLE_STATE_STYLES.occupied
          : hasPrintedBill
            ? TABLE_STATE_STYLES.billPrinted
            : isLockedByReservation
              ? TABLE_STATE_STYLES.reserved
              : TABLE_STATE_STYLES.available,
        menuOpen ? 'z-20' : 'z-0',
        className
      )}
    >
      {canOpen && (
        // Covers the card, under the other controls: a tap or Enter anywhere else opens the table.
        <button
          type="button"
          onClick={onNavigate}
          aria-label={`${t('tables.open_order')}: ${title}, ${stateText}`}
          className="absolute inset-0 rounded-lg hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        />
      )}

      <div className="pointer-events-none relative flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span dir="auto" className="min-w-0 break-words text-xl font-semibold leading-tight text-foreground">
              {title}
            </span>
            {bills.length > 0 && !hideAmounts && (
              <span className="shrink-0 text-lg font-semibold tabular-nums text-foreground">
                {formatCurrency(total)}
              </span>
            )}
          </div>
          {/* A free table stays two lines high: what else there is to say stands beside the seats. */}
          {isFree && (seats || badges.length > 0) && (
            <div className="flex flex-wrap items-center gap-x-2">
              {seats && <span className="text-13 text-muted-foreground">{seats}</span>}
              {badges.map(({ key, label, variant }) => (
                <Badge key={key} variant={variant} className="whitespace-nowrap py-0 text-13">
                  {label}
                </Badge>
              ))}
            </div>
          )}
        </div>
        <div className="pointer-events-auto -me-2 shrink-0">
          <TableActionsMenu
            table={table}
            isOpen={menuOpen}
            onOpenChange={onMenuOpenChange}
            onMerge={onMerge}
            onUnmerge={onUnmerge}
            onTransferTable={onTransferTable}
            onTransferCaptain={onTransferCaptain}
            showCaptainTransfer={showCaptainTransfer}
            onReserve={reservationEnabled ? onReserve : undefined}
          />
        </div>
      </div>

      {!isFree && (badges.length > 0 || seatedAt || needsAttention) && (
        <div className="pointer-events-none relative flex flex-wrap items-center gap-1 border-t border-hair2 pt-2">
          {badges.map(({ key, label, variant }) => (
            <Badge key={key} variant={variant} className="whitespace-nowrap text-13">
              {label}
            </Badge>
          ))}
          {seatedAt &&
            (needsAttention ? (
              // In words: a hover title does not exist on touch.
              <span
                role="img"
                aria-label={`${t('tables.seated_long', { minutes: minutesSeated(seatedAt, attentionNowMs) })}. ${t('tables.attention_badge_tooltip', { minutes: attentionThresholdMinutes ?? 0 })}`}
                className="ms-auto text-sm font-semibold tabular-nums text-destructive"
              >
                {t('tables.seated_long', { minutes: minutesSeated(seatedAt, attentionNowMs) })}
              </span>
            ) : (
              <span className="ms-auto flex items-center gap-1 text-sm tabular-nums text-muted-foreground">
                <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                {t('tables.seated_minutes', { minutes: minutesSeated(seatedAt, attentionNowMs) })}
              </span>
            ))}
        </div>
      )}

      {noOrder && <p className="pointer-events-none relative text-13 text-foreground">{t('tables.no_order_hint')}</p>}
      {notice && (
        <p role="alert" className="pointer-events-none relative text-13 text-foreground">
          {notice}
        </p>
      )}

      {(showPay || showPrint) && (
        <div className="pointer-events-none relative flex flex-wrap gap-2">
          {showPay &&
            payable.map((bill) => (
              <Button
                key={bill?.name ?? 'pay'}
                type="button"
                variant="outline"
                size="touch"
                className="pointer-events-auto min-w-0 flex-[3] border-hair2 bg-card px-2 font-semibold shadow-sm"
                onClick={() => onPay?.(bill)}
              >
                {payLabel(bill)}
              </Button>
            ))}
          {showPrint && (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="pointer-events-auto min-w-0 flex-[2] whitespace-normal border-hair2 bg-card px-1 font-semibold leading-tight shadow-sm"
              onClick={onPrint}
              disabled={isPrinting}
            >
              {isPrinting && <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin" />}
              {isPrinting ? t('pos_ui.printing') : t('payment.print_bill')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

export default TableCard;
