import { describe, expect, it } from 'vitest'
import { MOCK_MODES } from './mockModes'
import { initialView, selectGroup, selectMode, tapsToMode, type SelectorView } from './selector'

const summary = (v: SelectorView) => {
  switch (v.level) {
    case 'groups':
      return { level: v.level, groups: v.groups.map((g) => g.code) }
    case 'modes':
      return { level: v.level, group: v.group.code, modes: v.modes.map((m) => `${m.code}${m.available ? '' : ':' + (m.proof_step ?? m.reason)}`), canGoBack: v.canGoBack }
    case 'proof':
    case 'done':
      return { level: v.level, group: v.group.code, mode: v.mode.code, proof: v.mode.proof_step ?? null }
    default:
      return { level: v.level }
  }
}

describe('level-skip rules (snapshots)', () => {
  for (const [name, resp] of Object.entries(MOCK_MODES)) {
    it(`initial view: ${name}`, () => {
      const out: Record<string, unknown> = { initial: summary(initialView(resp)), taps: tapsToMode(resp) }
      for (const g of resp.groups) out[`open:${g.code}`] = summary(selectGroup(resp, g.code))
      expect(out).toMatchSnapshot()
    })
  }
})

describe('rules', () => {
  it('table context needs 0 taps', () => {
    expect(initialView(MOCK_MODES.table)).toMatchObject({ level: 'done', mode: { code: 'TABLE' } })
  })
  it('kiosk: one question, each group enters directly', () => {
    expect(initialView(MOCK_MODES.kiosk).level).toBe('groups')
    expect(selectGroup(MOCK_MODES.kiosk, 'DINING')).toMatchObject({ level: 'done', mode: { code: 'COUNTER' } })
    expect(selectGroup(MOCK_MODES.kiosk, 'TAKEAWAY')).toMatchObject({ level: 'done', mode: { code: 'PICKUP' } })
    expect(tapsToMode(MOCK_MODES.kiosk)).toBe(1)
  })
  it('home: two taps, dining modes go through a scan step', () => {
    expect(tapsToMode(MOCK_MODES.home)).toBe(2)
    expect(selectMode(MOCK_MODES.home, 'DINING', 'TABLE')).toMatchObject({ level: 'proof', mode: { proof_step: 'SCAN_TABLE' } })
  })
  it('never auto-skips into a mode that needs proof', () => {
    expect(selectGroup(MOCK_MODES.homeDiningOneProof, 'DINING')).toMatchObject({ level: 'modes' })
  })
  it('single group skips level 1; disabled child is shown but not counted', () => {
    expect(initialView(MOCK_MODES.takeawayOnly)).toMatchObject({ level: 'modes', canGoBack: false })
    expect(initialView(MOCK_MODES.deliveryDisabled)).toMatchObject({ level: 'modes' })
    const v = initialView(MOCK_MODES.deliveryDisabled)
    expect(v.level === 'modes' && v.modes.map((m) => m.code)).toEqual(['PICKUP', 'DELIVERY'])
  })
  it('a group with no children is hidden; nothing left is empty', () => {
    expect(initialView(MOCK_MODES.none).level).toBe('empty')
  })
  it('unreachable mode cannot be selected', () => {
    expect(selectMode(MOCK_MODES.deliveryDisabled, 'TAKEAWAY', 'DELIVERY').level).toBe('modes')
  })
})
