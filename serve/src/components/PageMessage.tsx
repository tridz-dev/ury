import { Button } from '@ury/ui'

export interface PageMessageProps {
  title: string
  text?: string | null
  action?: { label: string; onClick: () => void }
  secondary?: { label: string; onClick: () => void }
  back?: { label: string; onClick: () => void }
}

/** The whole page, when there is nothing else to show: what happened, what to do, and the button for it. */
export function PageMessage({ title, text, action, secondary, back }: PageMessageProps) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-6">
      <div className="flex w-full max-w-sm flex-col gap-2 text-center" role="alert">
        <h1 className="text-lg font-semibold text-foreground">{title}</h1>
        {text && <p className="text-base text-muted-foreground">{text}</p>}
        {(action || secondary || back) && (
          <div className="mt-4 flex flex-col gap-3">
            {action && (
              <Button size="lg" onClick={action.onClick}>
                {action.label}
              </Button>
            )}
            {secondary && (
              <Button size="lg" variant="outline" onClick={secondary.onClick}>
                {secondary.label}
              </Button>
            )}
            {back && (
              <Button size="lg" variant="ghost" onClick={back.onClick}>
                {back.label}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
