import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeAll } from 'vitest'
import { initI18n } from '../../i18n'

// main.tsx loads the texts before the first render; without them `t` returns the key.
beforeAll(() => initI18n('en'))

afterEach(() => {
  cleanup()
})
