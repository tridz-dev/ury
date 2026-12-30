import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get, getDocList } = vi.hoisted(() => ({ get: vi.fn(), getDocList: vi.fn() }))
vi.mock('@ury/core', () => ({ call: { get }, db: { getDocList } }))

import { billDue, billPayable } from './prepaid'
import { getOpenBillsPaidOnline, getPaidOnline } from './prepaid-api'
import { getActiveTableOrders } from './captain-table-api'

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
    expect(billPayable({ rounded_total: 100, grand_total: 99.5, custom_merged_total: 50.25 })).toBe(150.25)
    expect(billPayable({ rounded_total: 100, redeem_loyalty_points: 1, loyalty_amount: 30 })).toBe(70)
    expect(billPayable({ rounded_total: 100, redeem_loyalty_points: 0, loyalty_amount: 30 })).toBe(100)
  })
})

describe('getPaidOnline', () => {
  it('fails when the reply does not say what was paid online', async () => {
    get.mockResolvedValue({ message: { payable: 204 } })
    await expect(getPaidOnline('INV', 'POS')).rejects.toThrow()
    get.mockResolvedValue({ message: { payable: 204, paid_online: 184 } })
    await expect(getPaidOnline('INV', 'POS')).resolves.toBe(184)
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

  it('joins what was paid online to the table', async () => {
    getDocList.mockResolvedValue([row, { ...row, name: 'B', restaurant_table: 'T2' }])
    get.mockResolvedValue({ message: { data: [{ name: 'A', paid_online: 184 }, { name: 'B' }], next: false } })
    const orders = await getActiveTableOrders('Main')
    expect(orders.get('T1')).toMatchObject({ payable: 204, paidOnline: 184 })
    expect(orders.get('T2')).toMatchObject({ payable: 204, paidOnline: null })
  })

  it('keeps the tables, as unknown, when the online payments cannot be read', async () => {
    getDocList.mockResolvedValue([row])
    get.mockRejectedValue(new Error('offline'))
    expect((await getActiveTableOrders('Main')).get('T1')).toMatchObject({ paidOnline: null })
  })
})
