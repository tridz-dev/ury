import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ury/ui'
import { dirFor, pageLocale, translate } from '../../i18n'

interface ClosedOrderDialogProps {
  open: boolean
  /** Dishes the guest wanted to add are still in the cart, unsent. */
  unsent: boolean
  onStartAgain: () => void
}

/** The restaurant closed this order: it takes nothing more, so the only way on is a new one. */
function ClosedOrderDialog({ open, unsent, onStartAgain }: ClosedOrderDialogProps) {
  const locale = pageLocale()
  return (
    <Dialog open={open} closeOnEscape={false} dir={dirFor(locale)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{translate(locale, 'closed.title')}</DialogTitle>
          <DialogDescription className="text-base">
            {translate(locale, unsent ? 'closed.unsent' : 'closed.text')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <button
            onClick={onStartAgain}
            className="w-full rounded-md bg-primary py-3 text-base font-medium text-primary-foreground"
          >
            {translate(locale, 'closed.start')}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default ClosedOrderDialog
