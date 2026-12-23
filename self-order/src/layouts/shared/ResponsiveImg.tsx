import { buildSrcSet } from '../../lib/responsiveImage'
import type { ImageVariants } from '../../lib/imageConfig'

export interface ResponsiveImgProps {
  src: string
  alt: string
  width: number
  height: number
  sizes: string
  className?: string
  variants?: ImageVariants
  /** Above-the-fold image: load eagerly with high fetch priority. */
  priority?: boolean
}

/**
 * Image with lazy loading, async decode, intrinsic size (no layout shift) and
 * a `srcset` over server variants when present; falls back to `src` alone.
 */
function ResponsiveImg({ src, alt, width, height, sizes, className, variants, priority = false }: ResponsiveImgProps) {
  const srcSet = buildSrcSet(variants)
  return (
    <img
      src={src}
      alt={alt}
      width={width}
      height={height}
      srcSet={srcSet || undefined}
      sizes={srcSet ? sizes : undefined}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={priority ? 'high' : 'auto'}
      className={className}
    />
  )
}

export default ResponsiveImg
