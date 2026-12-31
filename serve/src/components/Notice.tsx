import type { ReactNode } from 'react'
import { AlertTriangle, CircleAlert } from 'lucide-react'
import { Alert, Button, cn } from '@ury/ui'

export interface NoticeProps {
  tone?: 'warning' | 'danger'
  children: ReactNode
  action?: { label: string; onClick: () => void; disabled?: boolean }
  secondary?: NoticeProps['action']
  className?: string
}

/** A message in the page: what went wrong and, when there is something to do, its button. Below the text where that would get narrow. */
export function Notice({ tone = 'danger', children, action, secondary, className }: NoticeProps) {
  const Icon = tone === 'danger' ? CircleAlert : AlertTriangle
  return (
    <Alert variant={tone} icon={<Icon className="h-5 w-5" aria-hidden />} className={cn('p-3 text-base', className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <span className="min-w-0 flex-1 basis-60">{children}</span>
        {(action || secondary) && (
          <div className="flex flex-wrap gap-2">
            {[action, secondary].map(
              (button) =>
                button && (
                  <Button
                    key={button.label}
                    type="button"
                    variant="outline"
                    size="touch"
                    className="shrink-0 text-foreground"
                    onClick={button.onClick}
                    disabled={button.disabled}
                  >
                    {button.label}
                  </Button>
                )
            )}
          </div>
        )}
      </div>
    </Alert>
  )
}
