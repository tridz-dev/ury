import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get, getDocList } = vi.hoisted(() => ({ get: vi.fn(), getDocList: vi.fn() }))
vi.mock('@ury/core', () => ({ call: { get }, db: { getDocList } }))

import { billDue, billPayable, tableDue } from './prepaid'
import { getBillTotals, getOpenBillsPaidOnline, getOtherOpenBills } from './prepaid-api'
import { getActiveTableOrders, withPaidOnline } from './captain-table-api'

beforeEach(() => {
  get.mockReset()
  getDocList.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('billDue', () => {
  it('takes the online payment off the bill once', () => {
    expect(billDue(204, 0)).toMatchObject({ state: 'none', toCollect: 204 })
    expect(billDue(204, 184)).toMatchObject({ state: 'part', toCollect: 20 })
    expect(billDue(204, 204)).toMatchObject({ state: 'covered', toCollect: 0 })
    expect(billDue(204, 240)).toMatchObject({ state: 'over', toCollect: 0, toRefund: 36 })
    expect(billDue(0.3, 0.1)).toMatchObject({ toCollect: 0.2 })
  })

  it.each([undefined, null, NaN, '184' as never])('treats %s as unknown, not as nothing paid', (paid) => {
    expect(billDue(204, paid)).toMatchObject({ state: 'unknown', toCollect: null })
  })
})

describe('billPayable', () => {
  it('uses the grand total without rounding, takes points off and adds the merged bill', () => {
    expect(billPayable({ rounded_total: 0, grand_total: 99.5 })).toBe(99.5)
    expect(billPayable({ rounded_total: 100, grand_total: 99.5, custom_merged_pos_invoice: 'B', custom_merged_total: 50.25 })).toBe(150.25)
    expect(billPayable({ rounded_total: 100, custom_merged_total: 50 })).toBe(100)
    expect(billPayable({ rounded_total: 100, redeem_loyalty_points: 1, loyalty_amount: 30 })).toBe(70)
    expect(billPayable({ rounded_total: 100, redeem_loyalty_points: 0, loyalty_amount: 30 })).toBe(100)
  })
})

describe('tableDue', () => {
  const bill = (payable: number, paidOnline: number | null | undefined) => ({ payable, paidOnline })
  it.each([
    [[bill(60, 0), bill(40, 40)], { state: 'part', toCollect: 60 }],
    [[bill(60, 60), bill(40, 40)], { state: 'covered', toCollect: 0 }],
    [[bill(60, 0), bill(40, 50)], { state: 'part', toCollect: 60, toRefund: 10 }],
    [[bill(60, 60), bill(40, 50)], { state: 'over', toCollect: 0, toRefund: 10 }],
    [[bill(60, null), bill(40, 40)], { state: 'unknown', toCollect: 60 }],
    [[bill(60, undefined), bill(40, null)], { state: 'checking', toCollect: 100 }],
    [[bill(60, 0), bill(40, 0)], { state: 'none', toCollect: 100 }],
  ])('%j', (bills, due) => {
    expect(tableDue(bills)).toMatchObject(due)
  })
})

describe('getBillTotals', () => {
  it('fails when the reply does not say what is due or what was paid online', async () => {
    get.mockResolvedValue({ message: { payable: 204 } })
    await expect(getBillTotals('INV', 'POS')).rejects.toThrow()
    get.mockResolvedValue({ message: { paid_online: 184 } })
    await expect(getBillTotals('INV', 'POS')).rejects.toThrow()
    get.mockResolvedValue({ message: { payable: 204, paid_online: 184 } })
    await expect(getBillTotals('INV', 'POS')).resolves.toEqual({ payable: 204, paidOnline: 184 })
  })
})

describe('getOtherOpenBills', () => {
  it('gives the other bills with their dishes, not this order or the bill merged with it', async () => {
    getDocList.mockResolvedValue([
      { name: 'A', grand_total: 10, restaurant_table: 'T1' },
      { name: 'B', custom_merged_pos_invoice: 'A', grand_total: 10, restaurant_table: 'T1' },
      { name: 'C', invoice_printed: 1, grand_total: 84, restaurant_table: 'T1' },
    ])
    get.mockImplementation(async (method: string) => {
      if (method.endsWith('get_payment_totals')) throw new Error('not your bill')
      if (method.endsWith('getPosInvoice')) return { message: { data: [{ name: 'C', paid_online: 14 }], next: false } }
      return { message: [[{ name: '1', item_name: 'Soup', qty: 2, amount: 84 }], []] }
    })
    await expect(getOtherOpenBills(['T1'], 'A', 'POS')).resolves.toEqual([
      { invoiceName: 'C', printed: true, payable: 84, paidOnline: 14, lines: [expect.objectContaining({ item_name: 'Soup' })] },
    ])
  })
})

describe('getOpenBillsPaidOnline', () => {
  it('reads every page of printed and unprinted bills and leaves out the ones not checked', async () => {
    get.mockImplementation(async (_method: string, args: { status: string; limit_start: number }) => {
      if (args.status === 'Draft') return { message: { data: [{ name: 'D', paid_online: 5 }], next: false } }
      return args.limit_start === 0
        ? { message: { data: [{ name: 'A', paid_online: 0 }, { name: 'B' }], next: true } }
        : { message: { data: [{ name: 'C', paid_online: 184 }], next: false } }
    })
    expect(Object.fromEntries(await getOpenBillsPaidOnline())).toEqual({ A: 0, C: 184, D: 5 })
  })
})

describe('getActiveTableOrders', () => {
  const row = { name: 'A', restaurant_table: 'T1', custom_merged_tables: null, waiter: 'w', grand_total: 204, invoice_printed: 0 }

  it('gives the orders without waiting for the online payments, which are filled in later', async () => {
    getDocList.mockResolvedValue([row, { ...row, name: 'B', restaurant_table: 'T2' }])
    const orders = await getActiveTableOrders('Main')
    expect(get).not.toHaveBeenCalled()
    expect(orders.get('T1')).toMatchObject({ payable: 204, paidOnline: undefined })
    const filled = withPaidOnline(orders, (invoice) => (invoice === 'A' ? 184 : null))
    expect(filled.get('T1')).toMatchObject({ payable: 204, paidOnline: 184 })
    expect(filled.get('T2')).toMatchObject({ payable: 204, paidOnline: null })
  })
})
