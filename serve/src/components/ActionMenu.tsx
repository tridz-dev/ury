import { useEffect, useRef, useState } from 'react'
import { Loader2, MoreVertical, type LucideIcon } from 'lucide-react'
import { Button, cn } from '@ury/ui'

export interface ActionMenuItem {
  key: string
  label: string
  icon: LucideIcon
  onSelect: () => void
  disabled?: boolean
  busy?: boolean
  danger?: boolean
  /** Something here needs a look: shows a dot on the row and on the button. */
  alert?: boolean
}

export interface ActionMenuProps {
  label: string
  items: ActionMenuItem[]
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** The one "more" menu of this app. Every row is a full 48px target with a word, not a bare icon. */
export function ActionMenu({ label, items, open, onOpenChange }: ActionMenuProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ end: true, up: false })

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      onOpenChange(false)
      rootRef.current?.querySelector('button')?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onOpenChange])

  if (items.length === 0) return null

  const toggle = () => {
    // Open towards the middle of the screen, so the panel never leaves it.
    const rect = rootRef.current?.getBoundingClientRect()
    if (!open && rect) {
      const inRightHalf = rect.left + rect.width / 2 > window.innerWidth / 2
      const rtl = document.documentElement.dir === 'rtl'
      setPlace({ end: inRightHalf !== rtl, up: rect.bottom + items.length * 48 > window.innerHeight })
    }
    onOpenChange(!open)
  }

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Button type="button" variant="ghost" size="icon" aria-label={label} aria-expanded={open} onClick={toggle}>
        <span className="relative inline-flex">
          <MoreVertical className="h-5 w-5" aria-hidden />
          {items.some((item) => item.alert) && (
            <span className="absolute -end-1 -top-1 h-2.5 w-2.5 rounded-full bg-destructive" data-testid="menu-alert" />
          )}
        </span>
      </Button>
      {open && (
        <div
          className={cn(
            'absolute z-50 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-lg',
            place.end ? 'end-0' : 'start-0',
            place.up ? 'bottom-full mb-1' : 'top-full mt-1'
          )}
        >
          {items.map(({ key, label: text, icon: Icon, onSelect, disabled, busy, danger, alert }) => (
            <Button
              key={key}
              type="button"
              variant="ghost"
              className={cn(
                'flex h-12 w-full justify-start gap-3 rounded-none px-4 text-base font-normal',
                danger && 'text-destructive hover:text-destructive'
              )}
              disabled={disabled || busy}
              onClick={() => {
                onOpenChange(false)
                onSelect()
              }}
            >
              {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Icon className="h-5 w-5" aria-hidden />}
              <span className="min-w-0 flex-1 truncate text-start">{text}</span>
              {alert && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-destructive" aria-hidden />}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
