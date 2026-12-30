import { describe, expect, it } from 'vitest';
import { countFiles, countText, increases, readBaseline } from '../../scripts/check-raw-colours.mjs';

describe('raw colours', () => {
  it('counts palette classes and hex values, not tokens', () => {
    expect(countText('text-gray-500 hover:bg-blue-50 border-s-red-200 color: "#fff" #1a2b3c')).toBe(5);
    expect(countText('text-muted-foreground bg-card border-border text-success-700 order #123')).toBe(0);
  });

  it('fails a file that gained one, and any new file that has one', () => {
    expect(increases({ 'a.tsx': 2, 'new.tsx': 1, 'b.tsx': 1 }, { 'a.tsx': 1, 'b.tsx': 3 })).toEqual([
      'a.tsx: 1 -> 2',
      'new.tsx: 0 -> 1',
    ]);
  });

  it('has not gone up in any file', () => {
    expect(increases(countFiles(), readBaseline())).toEqual([]);
  });
});
