import { beforeEach, expect, it, vi } from 'vitest'

const call = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@ury/core', () => ({ call }))

import { repeatServiceMode, setSessionServiceMode } from './serviceModes'

beforeEach(() => call.post.mockReset().mockResolvedValue({ message: { order_type: 'Dine In' } }))

it('gives a replaced session the mode and tent number the guest chose', async () => {
  await setSessionServiceMode('S1', 'TENT', { tent: '12' })
  await repeatServiceMode('S1', 'S2')
  await repeatServiceMode('S2', 'S3')
  const sent = call.post.mock.calls.map((c) => c[1])
  expect(sent.map((a) => a.session)).toEqual(['S1', 'S2', 'S3'])
  expect(sent[2]).toEqual({ ...sent[0], session: 'S3' })
})

it('sends nothing for a session without a chosen mode, or whose choice was refused', async () => {
  call.post.mockRejectedValueOnce(new Error('refused'))
  await setSessionServiceMode('X1', 'TENT').catch(() => undefined)
  await repeatServiceMode('X1', 'X2')
  await repeatServiceMode('Y1', 'Y2')
  expect(call.post).toHaveBeenCalledTimes(1)
})
