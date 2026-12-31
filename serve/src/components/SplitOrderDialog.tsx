import { useEffect, useMemo, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from '@ury/ui'
import { splitBill } from '../lib/order-api'
import { apiErrorMessage } from '../lib/api-error'
import { isUnanswered } from '../lib/sync-outcome'
import { t } from '../i18n'
import { Notice } from './Notice'

export interface SplitOrderLine {
  /** POS Invoice Item row name (split_bill move key). */
  name: string
  item_name: string
  qty: number
  item_code?: string
  rate?: number
}

export interface SplitOrderDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  invoiceId: string
  items: SplitOrderLine[]
  /** Customer DocType name (link id), not display label. */
  customerId?: string | null
  /** Shown above the buttons, when the quantities on screen may be old. */
  warning?: string | null
  onSuccess?: (result: { source_invoice: string; new_invoice: string }) => void
  /** No answer: the bill may have been split. The dialog closes, so the split is not tried again blindly. */
  onUnclear?: () => void
}

function dedupeByRowName(items: SplitOrderLine[]): SplitOrderLine[] {
  const seen = new Set<string>()
  const out: SplitOrderLine[] = []
  for (const item of items) {
    if (!item.name || seen.has(item.name)) continue
    seen.add(item.name)
    out.push(item)
  }
  return out
}

function parseQty(raw: string): number {
  const n = Number(raw)
  return Number.isFinite(n) ? n : NaN
}

/**
 * Itemized bill split against `ury.ury.doctype.ury_order.ury_order.split_bill`.
 * Move qty must be > 0 in aggregate and leave remaining qty on the source bill.
 */
export function SplitOrderDialog({
  open,
  onOpenChange,
  invoiceId,
  items,
  customerId,
  warning,
  onSuccess,
  onUnclear,
}: SplitOrderDialogProps) {
  const lines = useMemo(() => dedupeByRowName(items), [items])
  const [moveQty, setMoveQty] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setSubmitting(false)
    setAttempted(false)
    setMoveQty(Object.fromEntries(lines.map((line) => [line.name, ''])))
  }, [open, invoiceId, lines])

  const parsedMoves = useMemo(() => {
    return lines.map((line) => {
      const raw = moveQty[line.name] ?? ''
      const qty = raw.trim() === '' ? 0 : parseQty(raw)
      return { line, qty, raw }
    })
  }, [lines, moveQty])

  const validationError = useMemo(() => {
    let moving = 0
    let remaining = 0
    for (const { line, qty, raw } of parsedMoves) {
      if (raw.trim() !== '' && !Number.isFinite(qty)) {
        return t('serve.split_invalid', { item: line.item_name })
      }
      if (qty < 0) {
        return t('serve.split_invalid', { item: line.item_name })
      }
      if (qty > line.qty) {
        return t('serve.split_too_many', { item: line.item_name, qty: line.qty })
      }
      moving += qty
      remaining += line.qty - qty
    }
    if (moving <= 0) {
      return t('serve.split_none')
    }
    if (remaining <= 0) {
      return t('serve.split_all')
    }
    return null
  }, [parsedMoves])

  const reviewMoves = parsedMoves.filter((row) => row.qty > 0)

  const hasAnyInput = parsedMoves.some((row) => row.raw.trim() !== '')
  const showValidation = Boolean(validationError) && (attempted || hasAnyInput)

  const canSubmit = !validationError && !submitting && Boolean(invoiceId) && hasAnyInput

  const handleConfirm = async () => {
    setAttempted(true)
    if (!canSubmit || validationError) return
    setSubmitting(true)
    setError(null)
    const itemsToMove = reviewMoves.map(({ line, qty }) => ({
      name: line.name,
      qty,
    }))
    try {
      const result = await splitBill(invoiceId, itemsToMove, customerId || undefined)
      onSuccess?.(result)
      onOpenChange(false)
    } catch (err) {
      if (isUnanswered(err)) {
        onUnclear?.()
        onOpenChange(false)
        return
      }
      setError(apiErrorMessage(err, t('serve.split_failed')))
    } finally {
      setSubmitting(false)
    }
  }

  const step = (line: SplitOrderLine, by: number) =>
    setMoveQty((prev) => {
      const next = Math.min(Math.max((parseQty(prev[line.name] || '0') || 0) + by, 0), line.qty)
      return { ...prev, [line.name]: String(Number(next.toFixed(3))) }
    })

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent
        variant="large"
        size="lg"
        onClose={() => !submitting && onOpenChange(false)}
        className="flex max-h-dialog-max-h flex-col"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t('serve.split')}</DialogTitle>
          <DialogDescription>{t('serve.split_help')}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-2">
          {lines.length === 0 ? (
            <p className="py-6 text-base text-muted-foreground">{t('serve.split_empty')}</p>
          ) : (
            <ul className="divide-y divide-border">
              {parsedMoves.map(({ line, qty }) => (
                <li key={line.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                  <div className="min-w-0 flex-1 basis-32">
                    <p className="break-words text-base font-medium text-foreground">{line.item_name}</p>
                    <p className="text-sm text-muted-foreground" data-testid="split-moved">
                      {t('serve.split_of', { moved: Number.isFinite(qty) ? qty : 0, qty: line.qty })}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={`${t('serve.one_less')}, ${line.item_name}`}
                      disabled={submitting || !(qty > 0)}
                      onClick={() => step(line, -1)}
                    >
                      <Minus className="h-5 w-5" aria-hidden />
                    </Button>
                    <Input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={line.qty}
                      step="any"
                      placeholder="0"
                      aria-label={t('serve.split_move', { item: line.item_name })}
                      className="h-11 w-16 px-1 text-center text-base"
                      value={moveQty[line.name] ?? ''}
                      disabled={submitting}
                      onChange={(e) => setMoveQty((prev) => ({ ...prev, [line.name]: e.target.value }))}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={`${t('serve.one_more')}, ${line.item_name}`}
                      disabled={submitting || qty >= line.qty}
                      onClick={() => step(line, 1)}
                    >
                      <Plus className="h-5 w-5" aria-hidden />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {warning && (
            <Notice tone="warning" className="my-2">
              {warning}
            </Notice>
          )}
          {(error || showValidation) && <Notice className="my-2">{error || validationError}</Notice>}
        </div>

        <DialogFooter className="shrink-0">
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {t('common.cancel')}
          </Button>
          <Button type="button" size="lg" disabled={!canSubmit} onClick={() => void handleConfirm()}>
            {submitting ? t('serve.splitting') : t('serve.split')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default SplitOrderDialog
