import { ConfirmDialog } from '@ury/ui'
import { useServeStore } from '../store/serve-store'
import { t } from '../i18n'

/** Asks before the dishes that were not sent are removed. */
export function DiscardDialog({
  open,
  onOpenChange,
  order,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Whose dishes: "Table T1", "Takeaway". */
  order: string
}) {
  const discardDraft = useServeStore((state) => state.discardDraft)
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('serve.draft_title')}
      description={t('serve.discard_help', { order })}
      confirmVariant="danger"
      confirmLabel={t('serve.discard_dishes')}
      cancelLabel={t('common.cancel')}
      onConfirm={() => {
        onOpenChange(false)
        discardDraft()
      }}
    />
  )
}
