/**
 * Image loading settings for the self-order app. Sizes are CSS pixels; the
 * browser multiplies by the device pixel ratio when it picks from `srcset`.
 */
export const IMAGE_CONFIG = {
  /** Square menu photo intrinsic size, so the tile reserves space before load. */
  cardWidth: 512,
  cardHeight: 512,
  /** `sizes` hint for a grid tile: two columns on phones, more on wider screens. */
  cardSizes: '(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw',
  /** Product detail hero spans the column width. */
  heroWidth: 1024,
  heroHeight: 1024,
  heroSizes: '(min-width: 672px) 672px, 100vw',
} as const

/** Width (px) -> URL map of resized variants, when the server sends one. */
export type ImageVariants = Record<string | number, string> | null | undefined
