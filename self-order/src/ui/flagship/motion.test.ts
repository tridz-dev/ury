import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(process.cwd(), 'src/ui/flagship/motion.css'), 'utf8')

describe('motion.css', () => {
  it('declares every token and collapses durations under reduced motion', () => {
    for (const t of ['--hp-dur-sheet', '--hp-dur-fly', '--hp-dur-tick', '--hp-ease-sheet', '--hp-ease-spring', '--hp-stagger'])
      expect(css).toContain(`${t}:`)
    const reduced = css.slice(css.indexOf('prefers-reduced-motion'))
    expect(reduced).toContain('--hp-dur-sheet: 0ms')
    expect(css).toContain('.hp-skeleton { animation: none; }')
  })
  it('matches the Flutter durations', () => {
    expect(css).toContain('--hp-dur-sheet: 360ms')
    expect(css).toContain('--hp-dur-fly: 520ms')
    expect(css).toContain('--hp-dur-tick: 220ms')
  })
})
