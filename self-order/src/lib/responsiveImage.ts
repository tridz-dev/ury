import type { ImageVariants } from './imageConfig'

/** `srcset` string from a width -> URL variant map (keys `720` or `w720`), narrowest first; '' when none. */
export function buildSrcSet(variants: ImageVariants): string {
  if (!variants) return ''
  return Object.entries(variants)
    .map(([w, url]) => [Number(String(w).replace(/^w/i, '')), url] as const)
    .filter(([w, url]) => Number.isFinite(w) && w > 0 && !!url)
    .sort((a, b) => a[0] - b[0])
    .map(([w, url]) => `${url} ${w}w`)
    .join(', ')
}
