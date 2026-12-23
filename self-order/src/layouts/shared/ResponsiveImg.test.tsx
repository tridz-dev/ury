import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import ResponsiveImg from './ResponsiveImg'

describe('ResponsiveImg', () => {
  it('lazy loads with intrinsic size and no srcset by default', () => {
    render(<ResponsiveImg src="/files/a.jpg" alt="A" width={512} height={512} sizes="50vw" />)
    const img = screen.getByAltText('A')
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img).toHaveAttribute('decoding', 'async')
    expect(img).toHaveAttribute('width', '512')
    expect(img).not.toHaveAttribute('srcset')
  })
  it('uses variants and priority', () => {
    render(<ResponsiveImg src="/a.jpg" alt="B" width={1} height={1} sizes="100vw" priority variants={{ 360: '/a-360.webp' }} />)
    const img = screen.getByAltText('B')
    expect(img).toHaveAttribute('srcset', '/a-360.webp 360w')
    expect(img).toHaveAttribute('sizes', '100vw')
    expect(img).toHaveAttribute('loading', 'eager')
  })
})
