import { describe, expect, it } from 'vitest'
import { toE164 } from './phone'

describe('toE164', () => {
  it('keeps a number that already has a plus and strips punctuation', () => {
    expect(toE164('+966 (55) 123-4567')).toBe('+966551234567')
  })
  it('turns a 00 prefix into a plus', () => {
    expect(toE164('00966551234567')).toBe('+966551234567')
  })
  it('completes a national number with the default dial code and drops one leading zero', () => {
    expect(toE164('055 123 4567', '966')).toBe('+966551234567')
    expect(toE164('055 123 4567', '+966')).toBe('+966551234567')
  })
  it('rejects a national number when there is no default code', () => {
    expect(toE164('055 123 4567')).toBeNull()
  })
  it('rejects letters, empty, too short and too long input', () => {
    expect(toE164('')).toBeNull()
    expect(toE164('call me')).toBeNull()
    expect(toE164('+12345')).toBeNull()
    expect(toE164('+1234567890123456')).toBeNull()
  })
  it('rejects a country code that starts with zero', () => {
    expect(toE164('+0551234567')).toBeNull()
  })
})
