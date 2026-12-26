import { describe, expect, it } from 'vitest'
import { normalisePhone, parseMemberQr, parseTent } from './memberCode'
import { dirFor, messages, translate } from '../i18n'

const PREFIXES = { card: 'acme:card:', phone: 'acme:phone:' }

describe('parseMemberQr', () => {
  it('reads a loyalty card QR', () => {
    expect(parseMemberQr('acme:card:ct_abc12345', PREFIXES)).toEqual({ card_token: 'ct_abc12345' })
  })
  it('reads a My phone QR', () => {
    expect(parseMemberQr(' acme:phone:eyJhbGciOi.x-y_z \n', PREFIXES)).toEqual({ phone_token: 'eyJhbGciOi.x-y_z' })
  })
  it('rejects other payloads', () => {
    expect(parseMemberQr('https://evil.example', PREFIXES)).toBeNull()
    expect(parseMemberQr('acme:card:short', PREFIXES)).toBeNull()
    expect(parseMemberQr('acme:phone:a b', PREFIXES)).toBeNull()
    expect(parseMemberQr('acme:card:ct_abc12345', { card: '', phone: null })).toBeNull()
  })
})

describe('normalisePhone', () => {
  it('accepts international and local forms', () => {
    expect(normalisePhone('+971 50 123 4567')).toBe('+971501234567')
    expect(normalisePhone('00971501234567')).toBe('+971501234567')
    expect(normalisePhone('050-123-4567')).toBe('+971501234567')
  })
  it('rejects junk', () => {
    expect(normalisePhone('123')).toBeNull()
    expect(normalisePhone('abc')).toBeNull()
  })
})

describe('parseTent', () => {
  it('accepts 1..999 only', () => {
    expect(parseTent('14')).toBe('14')
    expect(parseTent('0')).toBeNull()
    expect(parseTent('1000')).toBeNull()
    expect(parseTent('1a')).toBeNull()
  })
})

describe('i18n', () => {
  it('has every English key in Arabic', () => {
    expect(Object.keys(messages.ar).sort()).toEqual(Object.keys(messages.en).sort())
  })
  it('is RTL for Arabic only', () => {
    expect(dirFor('ar')).toBe('rtl')
    expect(dirFor('en')).toBe('ltr')
  })
  it('fills params', () => {
    expect(translate('en', 'kiosk.member.welcome', { name: 'Aisha K.' })).toBe('Hello Aisha K.')
  })
})
