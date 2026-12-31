import { useEffect, useState, type RefObject } from 'react'

const WIDE = '(min-width: 1024px)'

/** True when the menu and the order fit side by side. */
export function useIsWide(): boolean {
  const [wide, setWide] = useState(() => Boolean(window.matchMedia?.(WIDE)?.matches))
  useEffect(() => {
    const query = window.matchMedia?.(WIDE)
    if (!query?.addEventListener) return
    const onChange = () => setWide(query.matches)
    onChange()
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  return wide
}

/** Keeps toasts above this page's bottom actions, however tall they are. Without a footer they sit at the edge. */
export function useToastsAbove(footer?: RefObject<HTMLElement | null>, key?: unknown) {
  useEffect(() => {
    const root = document.documentElement
    const place = () => root.style.setProperty('--toast-bottom', `${(footer?.current?.offsetHeight ?? 0) + 12}px`)
    place()
    let observer: ResizeObserver | undefined
    if (footer?.current && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(place)
      observer.observe(footer.current)
    }
    return () => {
      observer?.disconnect()
      root.style.removeProperty('--toast-bottom')
    }
  }, [footer, key])
}
