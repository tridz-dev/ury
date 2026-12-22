import { describe, expect, it } from 'vitest'
import { AR_KEYS, LABEL_KEYS, dir, reasonLabel, t } from './labels'
import { chipText } from './chip'
import { MOCK_MODES } from './mockModes'
import { STEP_MANIFEST, getModeStep, registerModeStep, registeredStepKeys } from './stepRegistry'

describe('step registry', () => {
  it('ships every manifest key', () => {
    expect(registeredStepKeys()).toEqual([...STEP_MANIFEST].sort())
  })
  it('every mock ui_step resolves', () => {
    for (const r of Object.values(MOCK_MODES))
      for (const g of r.groups) for (const m of g.modes) if (m.ui_step) expect(getModeStep(m.ui_step)).not.toBeNull()
  })
  it('registers plug-in steps and ignores unknown keys', () => {
    registerModeStep({ key: 'curbside.car' })
    expect(getModeStep('curbside.car')).toEqual({ key: 'curbside.car' })
    expect(getModeStep('nope')).toBeNull()
    expect(getModeStep(null)).toBeNull()
  })
})

describe('labels EN/AR', () => {
  it('AR covers every EN key', () => expect(AR_KEYS.sort()).toEqual(LABEL_KEYS.sort()))
  it('translates', () => {
    expect(t('group.takeaway', 'ar')).toBe('سفري')
    expect(t('mode.COUNTER')).toBe('Order at the counter')
    expect(dir('ar')).toBe('rtl')
    expect(reasonLabel('UNKNOWN', 'en')).toBe('Not available right now')
  })
  it('chip has at most two segments', () => {
    expect(chipText('DINING', 'Table 7')).toBe('Eat here · Table 7')
    expect(chipText('TAKEAWAY', 'Pickup ~12:40', 'ar')).toBe('سفري · Pickup ~12:40')
    expect(chipText('TAKEAWAY', null)).toBe('Take away')
  })
})
