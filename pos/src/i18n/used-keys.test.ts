import { describe, expect, it } from 'vitest';
import en from './locales/en.json';
import ar from './locales/ar.json';

type Tree = { [k: string]: string | Tree };

const sources = import.meta.glob(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../test/**', '!./**'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function flatten(tree: Tree, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([k, v]) =>
    k === '_meta' ? [] : typeof v === 'string' ? [prefix + k] : flatten(v, `${prefix}${k}.`),
  );
}

// A screen shows the raw key when the app asks for one that no locale has. Any quoted "section.name" whose
// section exists in en.json counts, so keys held in maps and ternaries are checked too.
const namespaces = Object.keys(en).filter((k) => k !== '_meta');
const keyLike = new RegExp(`['"\`]((?:${namespaces.join('|')})(?:\\.[a-z0-9_]+)+)['"\`]`, 'g');

describe('every key the app asks for exists', () => {
  const used = new Set<string>();
  for (const text of Object.values(sources)) {
    for (const [, key] of text.matchAll(keyLike)) used.add(key);
  }

  it('reads the sources', () => {
    expect(used.size).toBeGreaterThan(300);
  });

  it.each([
    ['en', en],
    ['ar', ar],
  ])('has them all in %s (fr and es fall back to English)', (_language, locale) => {
    const keys = flatten(locale as Tree);
    // A section name on its own is a prefix that code completes, not a key.
    const missing = [...used].filter((key) => !keys.includes(key) && !keys.some((k) => k.startsWith(`${key}.`)));
    expect(missing).toEqual([]);
  });
});
