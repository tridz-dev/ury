import { useEffect, useRef, type ReactNode } from 'react'
import { useI18n } from '../i18n'

/** Modal bottom sheet (side card on wide screens): Escape and scrim close it, focus moves in. */
export default function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const { t, dir } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [onClose])
  return (
    <>
      <div className="hp-scrim" onClick={onClose} data-testid="sheet-scrim" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        dir={dir}
        className="hp-sheet bg-background text-foreground shadow-2xl outline-none"
      >
        <div className="sticky top-0 z-10 flex justify-end bg-background/95 p-2 backdrop-blur">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('web.menu.close')}
            className="flex h-11 w-11 items-center justify-center rounded-full text-xl text-muted-foreground hover:bg-muted"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        {children}
      </div>
    </>
  )
}
