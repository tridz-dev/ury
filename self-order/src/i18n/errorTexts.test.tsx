import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { messages } from './messages'

const files = ['src/lib/accountErrors.ts', 'src/lib/otp.ts', 'src/hooks/useOtpVerification.ts']

describe('error texts made outside a component', () => {
  it.each(files)('%s: each has a translation, found by its English text', (file) => {
    const texts = [...readFileSync(file, 'utf8').matchAll(/'([A-Z][^'\n]*\.)'/g)].map((m) => m[1])
    expect(texts.length).toBeGreaterThan(1)
    const known = Object.values(messages.en) as string[]
    expect(texts.filter((text) => !known.includes(text))).toEqual([])
  })
})
