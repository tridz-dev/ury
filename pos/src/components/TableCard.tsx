import {
  CalendarClock,
  CircleDashed,
  Clock,
  Loader2,
  Printer,
  ReceiptText,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Badge, Button, cn, type BadgeProps } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import type { Table, TableReservation } from '../lib/table-api';
import { TableShapeIcon } from './TableShapeIcon';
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

/** Each state has its own border style, icon and words, so none depends on colour. */
export const TABLE_STATE_STYLES = {
  available: 'border-2 border-dashed border-border bg-card',
  occupied: 'border-2 border-solid border-warning-tint-border bg-warning-tint',
  billPrinted: 'border-4 border-solid border-primary-tint-border bg-primary-tint',
  reserved: 'border-4 border-double border-primary bg-card',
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
  mergeGroupLabel?: string;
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

  const states: { key: string; label: string; icon: LucideIcon; variant: BadgeProps['variant'] }[] = [];
  if (isOccupied) {
    states.push({ key: 'occupied', label: t('tables.occupied'), icon: Users, variant: 'warning' });
  }
  if (hasPrintedBill) {
    states.push({ key: 'printed', label: t('tables.bill_printed'), icon: ReceiptText, variant: 'info' });
  }
  if (isLockedByReservation) {
    states.push({ key: 'reserved', label: t('tables.reserved_badge'), icon: CalendarClock, variant: 'outline' });
  }
  if (!states.length) {
    states.push({ key: 'free', label: t('tables.available'), icon: CircleDashed, variant: 'success' });
  }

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

  const stateText = states.map((state) => state.label).join(', ');

  return (
    <div
      role="group"
      aria-label={table.name}
      className={cn(
        'relative flex min-h-40 flex-col gap-2 rounded-lg p-3',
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
          aria-label={`${t('tables.open_order')}: ${table.name}, ${stateText}`}
          className="absolute inset-0 rounded-md hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        />
      )}

      <div className="pointer-events-none relative flex items-start justify-between gap-1">
        <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2">
          <TableShapeIcon
            shape={table.table_shape || 'Rectangle'}
            className="h-5 w-5 shrink-0 text-muted-foreground"
          />
          <span
            dir="auto"
            className="min-w-0 break-words text-lg font-semibold leading-tight text-foreground"
            title={mergeGroupLabel ?? table.name}
          >
            {table.name}
          </span>
          {typeof table.no_of_seats === 'number' && (
            <span className="shrink-0 text-xs text-muted-foreground">
              <span className="sr-only">{t('tables.seats')}: </span>
              <span aria-hidden="true">· </span>
              {table.no_of_seats}
              <Users aria-hidden="true" className="ms-0.5 inline h-3 w-3" />
            </span>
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

      <div className="pointer-events-none relative flex flex-wrap items-center gap-1">
        {states.map(({ key, label, icon: Icon, variant }) => (
          <Badge key={key} variant={variant} className="gap-1 whitespace-nowrap">
            <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            {label}
          </Badge>
        ))}
        {paidOnline && <Badge variant="success">{t('paid_online.badge')}</Badge>}
        {table.is_take_away === 1 && <Badge variant="pending">{t('pos_ui.take_away')}</Badge>}
        {needsAttention && (
          <span
            role="img"
            aria-label={t('tables.attention_badge_label')}
            title={t('tables.attention_badge_tooltip', { minutes: attentionThresholdMinutes ?? 0 })}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-destructive text-xs font-bold leading-none text-destructive-foreground"
          >
            !
          </span>
        )}
      </div>

      <div className="pointer-events-none relative flex flex-col gap-1 text-sm text-muted-foreground">
        {(seatedAt || (bills.length > 0 && !hideAmounts)) && (
          <div className="flex items-center justify-between gap-2">
            {seatedAt ? (
              <span className="flex min-w-0 items-center gap-1">
                <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span className="sr-only">{t('tables.started_at')}</span>
                <span>{formatTime(seatedAt)}</span>
                <span>· {t('tables.seated_minutes', { minutes: minutesSeated(seatedAt, attentionNowMs) })}</span>
              </span>
            ) : (
              <span />
            )}
            {bills.length > 0 && !hideAmounts && (
              <span className="shrink-0 text-base font-semibold tabular-nums text-foreground">
                {formatCurrency(total)}
              </span>
            )}
          </div>
        )}
        {mergeGroupLabel && mergeGroupLabel !== table.name && (
          <p className="break-words text-xs font-medium" title={mergeGroupLabel}>
            {t('tables.merged_with_list', { tables: mergeGroupLabel })}
          </p>
        )}
        {isLockedByReservation && (
          <p className="text-xs font-medium text-foreground">
            {reservedAt ? t('tables.reserved_for', { time: formatTime(reservedAt) }) : t('tables.reserved_badge')}
          </p>
        )}
        {noOrder && <p className="text-xs">{t('tables.no_order_hint')}</p>}
      </div>

      {(isOccupied || payable.length > 0) && (
        <div className="pointer-events-none relative mt-auto flex flex-wrap gap-2">
          {onPay &&
            payable.map((bill) => (
              <Button
                key={bill?.name ?? 'pay'}
                type="button"
                variant="outline"
                className="pointer-events-auto h-11 min-w-0 flex-1 px-2"
                onClick={() => onPay(bill)}
              >
                {payLabel(bill)}
              </Button>
            ))}
          {isOccupied && !noOrder && (
            <Button
              type="button"
              variant="outline"
              className="pointer-events-auto h-11 min-w-0 flex-1 gap-1 px-2"
              onClick={onPrint}
              disabled={isPrinting}
            >
              {isPrinting ? (
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              ) : (
                <Printer aria-hidden="true" className="h-4 w-4" />
              )}
              {isPrinting ? t('pos_ui.printing') : t('pos_ui.print')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

export default TableCard;
