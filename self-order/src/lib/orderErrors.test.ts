import { describe, expect, it } from 'vitest'
import { mapOrderError } from './orderErrors'

const frappeError = (message: string, extra: Record<string, unknown> = {}) => ({
  _server_messages: JSON.stringify([JSON.stringify({ message })]),
  ...extra,
})

describe('mapOrderError', () => {
  it.each([
    'The minimum order total is 40.0',
    'Delivery ordering is not available',
    'The restaurant is closed right now',
    'We do not deliver to that area',
  ])('passes the server refusal through: %s', (text) => {
    expect(mapOrderError(frappeError(text))).toEqual({ kind: 'server-message', message: text, retryable: false })
  })

  it('strips markup from a server message', () => {
    expect(mapOrderError(frappeError('<b>Store</b> closed')).message).toBe('Store closed')
  })

  it('maps HTTP 429 to a wait message', () => {
    const mapped = mapOrderError({ httpStatus: 429, message: 'rate limit exceeded' })
    expect(mapped.kind).toBe('rate-limited')
    expect(mapped.retryable).toBe(true)
    expect(mapped.message).toMatch(/wait a minute/)
  })

  it('maps a rate limit text without a status', () => {
    expect(mapOrderError(frappeError('Too many requests')).kind).toBe('rate-limited')
  })

  it('maps a network failure', () => {
    expect(mapOrderError(new TypeError('Failed to fetch')).kind).toBe('network')
  })

  it('maps an expired session', () => {
    const mapped = mapOrderError(frappeError('Session expired'))
    expect(mapped.kind).toBe('session-expired')
    expect(mapped.retryable).toBe(false)
  })

  it('hides internals', () => {
    for (const raw of [
      'Error while placing order: Traceback (most recent call last) File "x.py"',
      'frappe.exceptions.ValidationError: boom',
      'Failed to create kitchen order ticket(s) for this order: KeyError',
      'x'.repeat(500),
    ]) {
      const mapped = mapOrderError(frappeError(raw))
      expect(mapped.kind).toBe('unavailable')
      expect(mapped.message).not.toMatch(/Traceback|frappe\.|\.py/)
    }
  })

  it('falls back to a generic message for an empty error', () => {
    expect(mapOrderError(undefined).kind).toBe('unavailable')
    expect(mapOrderError({ httpStatus: 500 }).kind).toBe('unavailable')
  })
})

describe('mapOrderError framework notes', () => {
  it('shows only the refusal when notes come first', () => {
    const err = {
      _server_messages: JSON.stringify([
        JSON.stringify({ message: 'Note: Changed customer name to Sam - 1 as Customer with same name already exists.' }),
        JSON.stringify({ message: 'The minimum order total is 40.0' }),
      ]),
    }
    expect(mapOrderError(err).message).toBe('The minimum order total is 40.0')
  })
})

describe('mapOrderError verification', () => {
  it('turns a not-verified refusal into a re-verify prompt', () => {
    const e = mapOrderError({ message: 'Please verify your mobile number first.' })
    expect(e.kind).toBe('verification')
    expect(e.message).toBe('Please verify your phone number to place this order.')
  })
})
