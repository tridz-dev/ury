import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@ury/core', () => ({ call: { get } }));

import { getProductionUnitsForBranch } from './production-api';

describe('getProductionUnitsForBranch', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads the list the server sends under message', async () => {
    get.mockResolvedValueOnce({ message: { production_units: ['Square Central Kitchen', 'المطبخ الرئيسي'] } });
    await expect(getProductionUnitsForBranch()).resolves.toEqual(['Square Central Kitchen', 'المطبخ الرئيسي']);
  });

  it('is empty when the server sends nothing', async () => {
    get.mockResolvedValueOnce({});
    await expect(getProductionUnitsForBranch()).resolves.toEqual([]);
  });
});
