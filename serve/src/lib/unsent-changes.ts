import type { useServeStore } from '../store/serve-store'
import { t } from '../i18n'

type State = Pick<
  ReturnType<typeof useServeStore.getState>,
  'activeOrders' | 'sentItems' | 'draftBaseline' | 'selectedCustomer' | 'customerSource' | 'noOfPax' | 'orderComment'
>

/** Names everything on this screen that the saved order does not have, before a reload takes it away. */
export function unsentChanges(state: State): string[] {
  const { activeOrders, sentItems, draftBaseline } = state
  const sent = new Map(sentItems.map((item) => [item.uniqueId, item]))
  const kept = new Set(activeOrders.map((item) => item.uniqueId))
  const changes: string[] = []
  for (const item of activeOrders) {
    const before = sent.get(item.uniqueId)
    const added = item.quantity - (before?.quantity ?? 0)
    if (added > 0) changes.push(t('serve.change_new', { qty: added, item: item.name }))
    if (added < 0) changes.push(t('serve.change_removed', { qty: -added, item: item.name }))
    if ((item.comment || '') !== (before?.comment || '')) {
      changes.push(
        item.comment
          ? t('serve.change_note', { item: item.name, note: item.comment })
          : t('serve.change_note_removed', { item: item.name })
      )
    }
  }
  for (const item of sentItems) {
    if (!kept.has(item.uniqueId)) changes.push(t('serve.change_removed', { qty: item.quantity, item: item.name }))
  }
  const customer = state.selectedCustomer
  const hasNewCustomer = draftBaseline
    ? (customer?.id ?? null) !== draftBaseline.customerId
    : state.customerSource === 'manual' && Boolean(customer)
  if (hasNewCustomer) {
    changes.push(customer ? t('serve.change_customer', { customer: customer.name }) : t('serve.change_customer_removed'))
  }
  if (state.noOfPax !== (draftBaseline?.noOfPax ?? 1)) changes.push(t('serve.change_guests', { guests: state.noOfPax }))
  if ((state.orderComment || '') !== (draftBaseline?.orderComment ?? '')) {
    changes.push(
      state.orderComment
        ? t('serve.change_order_note', { note: state.orderComment })
        : t('serve.change_order_note_removed')
    )
  }
  return changes
}
