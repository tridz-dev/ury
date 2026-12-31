import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { socket } = vi.hoisted(() => ({ socket: { on: vi.fn(), off: vi.fn() } }));
vi.mock('@ury/core', () => ({
  getGlobalSiteName: () => 'site',
  getRealtimeSocket: () => Promise.resolve(socket),
}));

import { useKotErrorChannels } from './realtime';

describe('useKotErrorChannels', () => {
  it('listens on the whole name of each unit, spaces and Arabic included', async () => {
    const units = ['Square Central Kitchen', 'المطبخ الرئيسي'];
    const { unmount } = renderHook(() => useKotErrorChannels('Old Town', units, () => {}));
    await waitFor(() => expect(socket.on).toHaveBeenCalledTimes(2));
    const names = units.map((unit) => `kot_error_Old Town_${unit}`);
    expect(socket.on.mock.calls.map((c) => c[0])).toEqual(names);
    unmount();
    expect(socket.off.mock.calls.map((c) => c[0])).toEqual(names);
  });
});
