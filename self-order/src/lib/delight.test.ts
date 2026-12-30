import { describe, expect, it } from 'vitest'
import { format, messages } from '../i18n'
import { greeting, isMilestone, LOADING_KEYS, momentAllowed, rotate, THANKS_KEYS } from './delight'

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)

describe('greeting', () => {
  it('follows the time of day (a Monday)', () => {
    const k = (h: number, m = 0) => greeting({ now: at(2026, 12, 21, h, m) }).key
    expect(k(4, 59)).toBe('delight.greet.late')
    expect(k(5)).toBe('delight.greet.morning')
    expect(k(11, 59)).toBe('delight.greet.morning')
    expect(k(12)).toBe('delight.greet.afternoon')
    expect(k(16, 59)).toBe('delight.greet.afternoon')
    expect(k(17)).toBe('delight.greet.evening')
    expect(k(21, 59)).toBe('delight.greet.evening')
    expect(k(22)).toBe('delight.greet.late')
  })
  it('Friday before 13:00 only', () => {
    expect(greeting({ now: at(2026, 12, 25, 9) }).key).toBe('delight.greet.friday')
    expect(greeting({ now: at(2026, 12, 25, 13) }).key).toBe('delight.greet.afternoon')
  })
  it('first visit, welcome back, Eid and iftar come from config', () => {
    const now = at(2026, 12, 21, 9)
    expect(greeting({ now, firstVisit: true })).toEqual({ key: 'delight.greet.firstVisit', needsName: false })
    expect(greeting({ now, hasUsual: true, sinceLastOpenMs: 14 * 86_400_000 }).key).toBe('delight.greet.welcomeBack')
    expect(greeting({ now, sinceLastOpenMs: 14 * 86_400_000 }).key).toBe('delight.greet.morning')
    expect(greeting({ now: at(2026, 3, 20, 9), calendar: { eidDays: ['2026-03-20'] } }).key).toBe('delight.greet.eid')
    expect(greeting({ now: at(2026, 3, 20, 9) }).key).not.toBe('delight.greet.eid')
    const cal = { ramadanDays: ['2026-02-25'], maghrib: at(2026, 2, 25, 18, 10) }
    expect(greeting({ now: at(2026, 2, 25, 17, 30), calendar: cal }).key).toBe('delight.greet.ramadanIftar')
    expect(greeting({ now: at(2026, 2, 25, 16), calendar: cal }).key).not.toBe('delight.greet.ramadanIftar')
  })
})

describe('copy', () => {
  it('every key exists in en and ar, Western digits only in ar', () => {
    expect(Object.keys(messages.ar).sort()).toEqual(Object.keys(messages.en).sort())
    for (const [k, v] of Object.entries(messages.ar)) expect(v, k).not.toMatch(/[٠-٩۰-۹]/)
    for (const k of [...LOADING_KEYS, ...THANKS_KEYS]) {
      expect(messages.en[k], k).toBeTruthy()
      expect(messages.ar[k], k).toBeTruthy()
    }
  })
  it('names the greeting for the member', () => {
    expect(format('en', messages.en['delight.greet.morning' as keyof typeof messages.en], { name: 'Asma' })).toBe('Good morning, Asma')
    expect(format('ar', messages.ar['delight.greet.morning' as keyof typeof messages.ar], { name: 'أسماء' })).toBe('صباح الخير يا أسماء')
  })
  it('resolves plurals with the locale categories, no braces left', () => {
    const plural = Object.entries(messages.en).filter(([, v]) => v.includes('plural'))
    expect(plural.length).toBeGreaterThan(3)
    for (const [k, v] of plural) {
      for (const n of [0, 1, 2, 3, 7, 11, 25, 100, 120]) {
        const en = format('en', v, { count: n, n, name: 'X' })
        const ar = format('ar', (messages.ar as Record<string, string>)[k], { count: n, n, name: 'X' })
        expect(en + ar, `${k} ${n}`).not.toMatch(/plural|\{count/)
      }
    }
    expect(format('ar', '{count, plural, zero{a} one{b} two{c} few{d} many{e} other{f}}', { count: 2 })).toBe('c')
    expect(format('ar', '{count, plural, zero{a} one{b} two{c} few{d} many{e} other{f}}', { count: 11 })).toBe('e')
    expect(format('en', '{count, plural, one{1 dish} other{{count} dishes}}', { count: 3 })).toBe('3 dishes')
  })
})

describe('rotation and suppression', () => {
  it('never repeats a line twice in a row and is stable per seed', () => {
    let prev: (typeof LOADING_KEYS)[number] | undefined
    for (let s = 0; s < 40; s++) {
      const k = rotate(LOADING_KEYS, prev, s)
      expect(k).not.toBe(prev)
      expect(rotate(LOADING_KEYS, prev, s)).toBe(k)
      prev = k
    }
  })
  it('suppresses on error and, if animated, on reduced motion; milestones are real', () => {
    expect(momentAllowed({ reduceMotion: true, errorOnScreen: false })).toBe(false)
    expect(momentAllowed({ reduceMotion: true, errorOnScreen: false, animated: false })).toBe(true)
    expect(momentAllowed({ reduceMotion: false, errorOnScreen: true })).toBe(false)
    expect([9, 10, 11, 25, 50, 51].map(isMilestone)).toEqual([false, true, false, true, true, false])
  })
})
