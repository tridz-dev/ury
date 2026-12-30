import { describe, expect, it } from 'vitest'
import { buildEntrySearch, parseEntry } from './entry'

describe('parseEntry', () => {
  it('reads a QR token', () => {
    expect(parseEntry('?t=abc')).toEqual({ token: 'abc', mode: null, target: null, view: null })
  })
  it('reads mode and branch, accepting pickup as takeaway', () => {
    expect(parseEntry('?mode=pickup&branch=Main').mode).toBe('takeaway')
    expect(parseEntry('?mode=TakeAway&branch=Main').mode).toBe('takeaway')
    expect(parseEntry('?mode=delivery&branch=Main')).toMatchObject({ mode: 'delivery', target: 'Main' })
  })
  it('prefers profile over branch', () => {
    expect(parseEntry('?mode=delivery&branch=B&profile=P').target).toBe('P')
  })
  it('ignores an unknown mode', () => {
    expect(parseEntry('?mode=drive-thru&branch=B').mode).toBeNull()
  })
  it('reads the status view marker', () => {
    expect(parseEntry('?view=status').view).toBe('status')
  })
})

describe('buildEntrySearch', () => {
  it('round-trips mode and branch', () => {
    expect(buildEntrySearch({ mode: 'delivery', target: 'Main St' })).toBe('?mode=delivery&branch=Main+St')
    expect(buildEntrySearch({ mode: 'takeaway', target: 'M' }, 'status')).toBe('?mode=takeaway&branch=M&view=status')
    expect(buildEntrySearch({ mode: null, target: null })).toBe('')
  })
})
