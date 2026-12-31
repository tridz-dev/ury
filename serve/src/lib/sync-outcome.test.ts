import { describe, expect, it } from 'vitest'
import {
  classifySyncOutcome,
  classifySyncThrownError,
  pendingSendStep,
  unwrapSyncMessage,
} from './sync-outcome'

describe('sync_order outcome classification (backend semantics)', () => {
  it('treats invoice.as_dict()-shaped success (with name) as success', () => {
    // Mirrors ury_order.sync_order success: return invoice.as_dict()
    const wrapped = {
      message: {
        name: 'ACC-POS-2026-00042',
        customer: 'CUST-0001',
        items: [{ name: 'row-1', item_code: 'ITEM', qty: 1, rate: 10 }],
        status: 'Draft',
      },
    }
    const unwrapped = unwrapSyncMessage(wrapped)
    expect(unwrapped && 'name' in unwrapped ? unwrapped.name : null).toBe('ACC-POS-2026-00042')
    expect(classifySyncOutcome(wrapped)).toEqual({
      kind: 'success',
      invoiceName: 'ACC-POS-2026-00042',
    })
  })

  it('treats { status: Failure } as failure (no clear/navigate)', () => {
    expect(classifySyncOutcome({ message: { status: 'Failure' } })).toEqual({
      kind: 'failure',
    })
  })

  it('treats missing invoice name as uncertain (do not clear draft)', () => {
    expect(classifySyncOutcome({ message: { status: 'Draft' } })).toEqual({
      kind: 'uncertain',
    })
    expect(classifySyncOutcome({ message: null })).toEqual({ kind: 'uncertain' })
    expect(classifySyncOutcome(undefined)).toEqual({ kind: 'uncertain' })
  })

  it('classifies KOT creation throw as failure (rolled back), not uncertain', () => {
    const thrown = classifySyncThrownError({
      message: 'Failed to create kitchen order ticket(s) for this order: no production unit',
    })
    expect(thrown.kind).toBe('failure')
    expect(thrown.message).toMatch(/kitchen order ticket/i)
  })

  it('keeps non-KOT throws as uncertain (do not weaken resend gate)', () => {
    const thrown = classifySyncThrownError({ message: 'Network Error' })
    expect(thrown.kind).toBe('uncertain')
  })

  it('takes an answer to a first send as a refusal, but not one to a repeat', () => {
    const refusal = { httpStatus: 417, message: 'No access' }
    expect(classifySyncThrownError(refusal).kind).toBe('failure')
    expect(classifySyncThrownError(refusal, true).kind).toBe('uncertain')
    for (const httpStatus of [0, 408, 500, 502, 504]) {
      expect(classifySyncThrownError({ httpStatus, message: 'x' }).kind).toBe('uncertain')
    }
  })

  it.each([
    [1, false, 'me', 'repeat'],
    [1, true, 'me', 'repeat'],
    [5, false, 'me', 'look'],
    [5, true, 'me', 'stop'],
    [11 * 60, false, 'me', 'look'],
    [12 * 60 + 1, false, 'me', 'stop'],
    [1, false, 'someone else', 'stop'],
    [-2, false, 'me', 'stop'],
  ])('after %i minutes (takeaway: %s, signed in: %s): %s', (minutes, isTakeaway, user, step) => {
    expect(pendingSendStep({ user: 'me', at: 0 }, { isTakeaway, user, now: minutes * 60_000 })).toBe(step)
  })
})
