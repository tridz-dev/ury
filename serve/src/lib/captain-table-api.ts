import { db } from '@ury/core';
import { getCaptainTransferCandidates } from './order-api';
import { DOCTYPES } from '../data/doctypes';
import { parseMergedWith } from './table-utils';
import { billPayable, type OpenBill } from './prepaid';

/**
 * Bulk data needed to render the Captain table grid: which table is
 * occupied by which order/waiter, its running total, and whether the bill
 * has already been printed (locked for further edits by a non-billing
 * Captain).
 *
 * DELIBERATE DESIGN CHOICE: the existing table-listing API
 * (`getTables()` in `pos/src/lib/table-api.ts`, reused as-is here) returns
 * `occupied` / `latest_invoice_time` / `merged_with` but does NOT carry
 * `waiter` or a running total — those only exist on the POS Invoice. The
 * per-table alternative, `get_table_order_context(table)`
 * (`ury.ury.doctype.ury_order.ury_order.get_table_order_context`), would
 * require one backend round-trip per visible table card (N+1) and also
 * does a permission/ownership computation we don't need just to *render*
 * a grid.
 *
 * Instead this fetches all active (`docstatus = 0`) POS Invoices for the
 * branch in a single bulk read — the same `db.getDocList(DOCTYPES.POS_INVOICE, ...)`
 * pattern already used for bulk invoice reads in `pos/src/lib/invoice-api.ts`
 * (`getMergeBillCandidates`, `getLinkedMergeSecondaries`) — and joins the
 * rows to tables client-side by `restaurant_table` / `custom_merged_tables`.
 * One call per branch (not per room, not per table) is enough to annotate
 * every table card with waiter/ownership/total/billed-state.
 */
export interface TableBill extends OpenBill {
  invoiceName: string;
  waiter: string;
  invoicePrinted: boolean;
}

/** The order the table opens with, and the other bills still open on it (after a split, or printed earlier). */
export interface ActiveTableOrder extends TableBill {
  otherBills?: TableBill[];
}

interface ActiveInvoiceRow {
  name: string;
  creation?: string;
  restaurant_table: string | null;
  custom_merged_tables: string | null;
  waiter: string;
  grand_total: number;
  rounded_total?: number | null;
  custom_merged_pos_invoice?: string | null;
  custom_merged_total?: number | null;
  redeem_loyalty_points?: number | null;
  loyalty_amount?: number | null;
  invoice_printed: number;
}

/**
 * Open bills by table. What was paid online is not known here (`paidOnline` is undefined): that check is
 * slower and may fail, and nobody waits for it to open a table. See `withPaidOnline`.
 */
export async function getActiveTableOrders(
  branch: string
): Promise<Map<string, ActiveTableOrder>> {
  const rows = (await db.getDocList(DOCTYPES.POS_INVOICE, {
    fields: [
      'name',
      'creation',
      'restaurant_table',
      'custom_merged_tables',
      'waiter',
      'grand_total',
      'rounded_total',
      'custom_merged_pos_invoice',
      'custom_merged_total',
      'redeem_loyalty_points',
      'loyalty_amount',
      'invoice_printed',
    ],
    filters: [
      ['branch', '=', branch],
      ['docstatus', '=', 0],
    ],
    limit: '*' as unknown as number,
    asDict: true,
  } as unknown as Parameters<typeof db.getDocList>[1])) as unknown as ActiveInvoiceRow[];

  const byName = new Map(rows.map((row) => [row.name, row]));
  // The server opens a table with its newest bill that is not printed yet, so that one leads.
  const sorted = [...rows].sort(
    (a, b) =>
      Number(a.invoice_printed === 1) - Number(b.invoice_printed === 1) ||
      (b.creation ?? '').localeCompare(a.creation ?? '')
  );

  const rowsByTable = new Map<string, ActiveInvoiceRow[]>();
  for (const row of sorted) {
    for (const table of new Set([row.restaurant_table, ...parseMergedWith(row.custom_merged_tables)])) {
      if (!table) continue;
      const held = rowsByTable.get(table) ?? [];
      // Each bill of a merged pair already counts the other one.
      if (held.some((other) => other.custom_merged_pos_invoice === row.name)) continue;
      rowsByTable.set(table, [...held, row]);
    }
  }

  const toBill = (row: ActiveInvoiceRow): TableBill => ({
    invoiceName: row.name,
    waiter: row.waiter,
    payable: billPayable(row, byName.get(row.custom_merged_pos_invoice ?? '')),
    paidOnline: undefined,
    invoicePrinted: row.invoice_printed === 1,
  });
  return new Map(
    [...rowsByTable].map(([table, [first, ...others]]) => [
      table,
      { ...toBill(first), otherBills: others.map(toBill) },
    ])
  );
}

/** The same orders with what was paid online on each of their bills. */
export function withPaidOnline(
  orders: Map<string, ActiveTableOrder>,
  paidOnline: (invoice: string) => number | null | undefined
): Map<string, ActiveTableOrder> {
  const fill = <T extends TableBill>(bill: T): T => ({ ...bill, paidOnline: paidOnline(bill.invoiceName) });
  return new Map(
    [...orders].map(([table, order]) => [table, { ...fill(order), otherBills: order.otherBills?.map(fill) }])
  );
}

/**
 * Bulk-resolves `full_name` for a set of user ids (e.g. the distinct
 * `waiter` values found in {@link getActiveTableOrders}), so occupied table
 * cards can show a human name instead of a raw user id/email. One call for
 * the whole set, not one per table. Mirrors the `db.getDocList('User', ...)`
 * pattern already used in `pos/src/components/CaptainTransferDialog.tsx`.
 */
export async function getUserFullNames(
  userNames: string[]
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(userNames.filter(Boolean)));
  if (unique.length === 0) return new Map();

  const rows = (await db.getDocList('User', {
    fields: ['name', 'full_name'],
    filters: [['name', 'in', unique]],
    limit: unique.length,
    asDict: true,
  } as unknown as Parameters<typeof db.getDocList>[1])) as Array<{
    name: string;
    full_name?: string;
  }>;

  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.name, row.full_name || row.name);
  }
  return map;
}


export interface BranchCaptain {
  name: string;
  label: string;
}

/**
 * Captain-transfer targets: enabled users on the session user's branch
 * (Branch.user rows) holding URY Cashier, URY Captain or URY Manager,
 * resolved server-side by `get_captain_transfer_candidates`. `branch` is kept
 * for callers; the server scopes by the session user's branch.
 */
export async function getBranchCaptains(
  _branch: string,
  opts?: { search?: string; exclude?: string; limit?: number }
): Promise<BranchCaptain[]> {
  const rows = await getCaptainTransferCandidates({
    search: (opts?.search || '').trim(),
    exclude: opts?.exclude,
    limit: opts?.limit ?? 20,
  });
  return rows.map((row) => ({ name: row.name, label: row.full_name || row.name }));
}
