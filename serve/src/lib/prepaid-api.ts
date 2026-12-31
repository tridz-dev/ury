import { call, db } from '@ury/core'
import { DOCTYPES } from '../data/doctypes'
import { billPayable, isPaidAmount, type BillAmounts } from './prepaid'
import { getPOSInvoiceItems } from './invoice-api'
import { parseMergedWith } from './table-utils'
import { withTimeLimit } from './time-limit'

/** After this a check counts as failed, so no screen waits for it without end. */
export const CHECK_LIMIT_MS = 10_000

export interface BillTotals {
  /** What the bill asks for now, before online payments: discounts, points and the merged bill are in it. */
  payable: number
  paidOnline: number
}

/** The amounts of an open bill, both from one answer of the server. Throws when it cannot say. */
export async function getBillTotals(
  invoice: string,
  posProfile: string,
  table: string | null = null
): Promise<BillTotals> {
  const res = await withTimeLimit(
    call.get<{ message?: { payable?: unknown; paid_online?: unknown } }>(
      'ury.ury.doctype.ury_order.ury_order.get_payment_totals',
      { invoice, pos_profile: posProfile, table, additionalDiscount: null }
    ),
    CHECK_LIMIT_MS
  )
  const { payable, paid_online: paidOnline } = res?.message ?? {}
  if (!isPaidAmount(payable) || !isPaidAmount(paidOnline)) throw new Error('payable or paid_online missing')
  return { payable, paidOnline }
}

export interface OtherBillLine {
  name: string
  item_name: string
  qty: number
  amount: number
}

/** A bill that is still open on the table, besides the order on screen. */
export interface OtherBill {
  invoiceName: string
  printed: boolean
  payable: number
  paidOnline: number | null
  /** Null when the dishes could not be read. */
  lines: OtherBillLine[] | null
}

interface OtherBillRow extends BillAmounts {
  name: string
  creation?: string
  restaurant_table: string
  custom_merged_tables?: string | null
  invoice_printed: number
}

/**
 * The bills open on these tables besides `invoice` and the one merged with it. The server opens a table with an
 * order that is not printed, so a printed bill that is not paid yet is found only here.
 */
export async function getOtherOpenBills(
  tables: string[],
  invoice: string | null,
  posProfile: string
): Promise<OtherBill[]> {
  const found = (await withTimeLimit(
    db.getDocList(DOCTYPES.POS_INVOICE, {
      fields: [
        'name',
        'creation',
        'restaurant_table',
        'custom_merged_tables',
        'invoice_printed',
        'grand_total',
        'rounded_total',
        'redeem_loyalty_points',
        'loyalty_amount',
        'custom_merged_pos_invoice',
        'custom_merged_total',
      ],
      filters: [['docstatus', '=', 0]],
      // A bill can name a table only as a merged one. The text match also finds T10 for T1, sorted out below.
      orFilters: [
        ['restaurant_table', 'in', tables],
        ...tables.map((table) => ['custom_merged_tables', 'like', `%${table}%`]),
      ],
      limit: 0,
      asDict: true,
    } as unknown as Parameters<typeof db.getDocList>[1]),
    CHECK_LIMIT_MS
  )) as unknown as OtherBillRow[]
  const rows = found.filter((row) =>
    [row.restaurant_table, ...parseMergedWith(row.custom_merged_tables)].some((table) => tables.includes(table))
  )

  const others: OtherBillRow[] = []
  for (const row of [...rows].sort((a, b) => (a.creation ?? '').localeCompare(b.creation ?? ''))) {
    const partner = row.custom_merged_pos_invoice
    // Each bill of a merged pair already counts the other one.
    if (row.name === invoice || (partner && (partner === invoice || others.some((bill) => bill.name === partner)))) continue
    others.push(row)
  }

  // The totals are refused on the bill of another captain. The order lists say at least what was paid online.
  let listed: Promise<Map<string, number>> | undefined
  const readTotals = async (row: OtherBillRow): Promise<{ payable: number; paidOnline: number | null }> => {
    try {
      // With no table, or the wrong one, the server answers with the zeros of a new bill.
      return await getBillTotals(row.name, posProfile, row.restaurant_table)
    } catch (error) {
      console.error('Could not read the totals of the other bill', error)
    }
    const partner = rows.find((bill) => bill.name === row.custom_merged_pos_invoice)
    const payable = billPayable(row, partner)
    // The points used on a merged bill that is not here are not known, so neither is what is left.
    if (row.custom_merged_pos_invoice && !partner) return { payable, paidOnline: null }
    listed ??= getOpenBillsPaidOnline().catch(() => new Map<string, number>())
    return { payable, paidOnline: (await listed).get(row.name) ?? null }
  }

  return Promise.all(
    others.map(async (row) => {
      const [totals, lines] = await Promise.all([
        readTotals(row),
        withTimeLimit(getPOSInvoiceItems(row.name), CHECK_LIMIT_MS).then(
          ({ items }) => items,
          () => null
        ),
      ])
      return { invoiceName: row.name, printed: row.invoice_printed === 1, ...totals, lines }
    })
  )
}

const PAGE = 100

async function readOpenBills(status: 'Unbilled' | 'Draft', into: Map<string, number>): Promise<void> {
  for (let start = 0; ; start += PAGE) {
    const res = await call.get<{ message: { data: Array<{ name: string; paid_online?: unknown }>; next: boolean } }>(
      'ury.ury_pos.api.getPosInvoice',
      { status, limit: PAGE, limit_start: start }
    )
    const { data, next } = res.message
    for (const bill of data) {
      if (isPaidAmount(bill.paid_online)) into.set(bill.name, bill.paid_online)
    }
    if (!next || data.length === 0) return
  }
}

/**
 * Money already paid online on each open bill of the branch, by invoice. The server leaves
 * `paid_online` out of a bill it could not check: that bill is not in the map, and is unknown.
 */
export async function getOpenBillsPaidOnline(): Promise<Map<string, number>> {
  const paid = new Map<string, number>()
  await withTimeLimit(
    Promise.all([readOpenBills('Unbilled', paid), readOpenBills('Draft', paid)]),
    CHECK_LIMIT_MS
  )
  return paid
}
