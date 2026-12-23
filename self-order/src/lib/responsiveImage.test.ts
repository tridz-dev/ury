import { describe, expect, it } from 'vitest'
import { buildSrcSet } from './responsiveImage'

describe('buildSrcSet', () => {
  it('is empty without variants', () => {
    expect(buildSrcSet(null)).toBe('')
    expect(buildSrcSet({})).toBe('')
  })
  it('orders by width and drops bad entries', () => {
    expect(buildSrcSet({ 720: '/b.webp', 360: '/a.webp', x: '/c', 0: '/d', 1080: '' })).toBe('/a.webp 360w, /b.webp 720w')
  })
})
