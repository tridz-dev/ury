import { apiErrorMessage } from '../lib/api-error'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { ChevronLeft, ClipboardList, Loader2, MessageSquare, Minus, Plus } from 'lucide-react'
import {
  Button,
  CommentDialog,
  CustomerPicker,
  Spinner,
  TablePickerDialog,
  UserPickerDialog,
  ConfirmDialog,
  EmptyState,
  showToast,
} from '@ury/ui'
import { createSendGuard, formatCurrency, itemsNotSentToKitchen } from '@ury/core'
import { useServeStore } from '../store/serve-store'
import { useRootStore, type RootState } from '../store/root-store'
import {
  captainTransfer,
  reprintKot,
  syncOrder,
  type SyncOrderRequest,
  tableTransfer,
} from '../lib/order-api'
import {
  classifySyncOutcome,
  classifySyncThrownError,
  mayClearReconcileGate,
  reconcileBannerCopy,
  type ReconcileReason,
} from '../lib/sync-outcome'
import { printOrder } from '../lib/print'
import { clearBillPrintFailure } from '../lib/bill-print-failures'
import { BILL_PRINT_RESULT_EVENT, type BillPrintResultDetail } from '../lib/bill-print-events'
import { resolvePrintFormat } from '../lib/invoice-api'
import { getVacantTablesForBranch, type Table } from '../lib/table-api'
import { DINE_IN, TAKEAWAY } from '../data/order-types'
import { useTableOrderContext, type OrderDeltaLine } from '../hooks/useTableOrderContext'
import ServeMenu from '../components/ServeMenu'
import AttachLoyaltyMember from '../components/AttachLoyaltyMember'
import type { LoyaltyMemberInfo } from '../lib/loyalty-member-api'
import CaptainOrderLine from '../components/CaptainOrderLine'
import { OrderTotals } from '../components/OrderTotals'
import { OtherBills, OtherBillsNotice } from '../components/OtherBills'
import { usePaidOnline } from '../hooks/usePaidOnline'
import { billDue, billPayable } from '../lib/prepaid'
import { withTimeLimit } from '../lib/time-limit'
import { t } from '../i18n'
import { Notice } from '../components/Notice'
import { PageMessage } from '../components/PageMessage'
import { ServiceRequestsButton } from '../components/ServiceRequests'
import { useIsWide, useToastsAbove } from '../hooks/useScreen'
import CaptainActionsMenu from '../components/CaptainActionsMenu'
import { canCancelOrder, cancelOrder } from '../lib/cancel-api'
import { getCustomerFavouriteItems } from '../lib/serve-extras-api'
import { addCustomer, searchCustomers } from '../lib/customer-api'
import { getBranchCaptains } from '../lib/captain-table-api'
import { parseMergedWith } from '../lib/table-utils'
import { useCaptainContext } from '../hooks/useCaptainContext'
import { getCaptainContext } from '../lib/captain-context-api'
import { SplitOrderDialog } from '../components/SplitOrderDialog'
import { canSplitBill } from '../lib/split-eligibility'
import { validateCartAgainstMenu } from '../lib/cart-validation'

type Mode = 'menu' | 'order'

/** How long the warning about online payments may wait for the check after Print bill. */
const PRINT_WARNING_MS = 3_000

function parseCustomer(row: { name: string; content?: string }) {
  return {
    id: row.name,
    name: row.content?.match(/Customer Name : ([^|]+)/)?.[1]?.trim() || row.name,
    phone: row.content?.match(/Mobile Number : ([^|]+)/)?.[1]?.trim() || '',
  }
}

/** Trying again starts the page afresh, so the table and its order are both read again. */
export default function OrderPage() {
  const [attempt, setAttempt] = useState(0)
  return <OrderScreen key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function OrderScreen({ onRetry }: { onRetry: () => void }) {
  const { table } = useParams<{ table: string }>()
  const navigate = useNavigate()
  const user = useRootStore((s: RootState) => s.user)
  const isDelivery = useLocation().pathname === '/delivery'
  const isTakeaway = !table || table === 'takeaway' || isDelivery
  const {
    capabilities,
    context: captainContext,
  } = useCaptainContext()
  const canTakeawayOrder = Boolean(capabilities?.canTakeawayOrder)

  const {
    context,
    permissions,
    isContextLoading,
    contextError,
    isOrderReady,
    alreadyOrderedLines,
    newOrChangedLines,
    reductionPendingLines,
    refetchContext,
    refreshContext,
  } = useTableOrderContext(isTakeaway ? undefined : table)

  const {
    activeOrders,
    menuItems,
    addToOrder,
    removeFromOrder,
    updateQuantity,
    updateItemComment,
    isUpdatingOrder,
    orderId,
    posProfile,
    orderComment,
    setOrderComment,
    noOfPax,
    setNoOfPax,
    lastModifiedTime,
    selectedRoom,
    selectedCustomer,
    setSelectedCustomer,
    clearTableOrder,
    loadTableOrder,
    isOrderInteractionDisabled,
    submitting,
    setSubmitting,
    selectedOrderType,
    startTakeaway,
    startDelivery,
    hasUnsentDraft,
  } = useServeStore()

  const [orderNoteOpen, setOrderNoteOpen] = useState(false)
  const [loyaltyMember, setLoyaltyMember] = useState<LoyaltyMemberInfo | null>(null)
  const [mode, setMode] = useState<Mode>('order')
  const isWide = useIsWide()
  /** The one line that shows its controls. */
  const [openLine, setOpenLine] = useState<string | null>(null)
  /** What the last tap could not do; it stays above the main button until the next try. */
  const [notice, setNotice] = useState<string | null>(null)
  const loadError = useServeStore((state) => state.error)
  const footerRef = useRef<HTMLDivElement>(null)
  const initializedTable = useRef<string | null>(null)
  // Taken before the first await in handleSend; `submitting` state lags behind a fast second tap.
  const [sendGuard] = useState(createSendGuard)
  const [noteLine, setNoteLine] = useState<OrderDeltaLine | null>(null)
  const [isActionsOpen, setIsActionsOpen] = useState(false)
  const [isReprintingKot, setIsReprintingKot] = useState(false)
  const [isPrintingBill, setIsPrintingBill] = useState(false)
  const [transferOpen, setTransferOpen] = useState(false)
  const [transferDestinations, setTransferDestinations] = useState<Table[]>([])
  const [transferLoading, setTransferLoading] = useState(false)
  const [captainOpen, setCaptainOpen] = useState(false)
  const [captainSearch, setCaptainSearch] = useState('')
  const [captainOptions, setCaptainOptions] = useState<Array<{ name: string; label: string }>>([])
  const [captainLoading, setCaptainLoading] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelAllowed, setCancelAllowed] = useState(false)
  const [customerResults, setCustomerResults] = useState<Array<{ id: string; name: string; phone: string }>>([])
  const [customerSearching, setCustomerSearching] = useState(false)
  const [favourites, setFavourites] = useState<Array<{ name: string; onSelect: () => void }>>([])
  const [splitOpen, setSplitOpen] = useState(false)
  const [splitStale, setSplitStale] = useState(false)
  const needsReconcile = useServeStore((state) => state.needsReconcile)
  const setNeedsReconcile = useServeStore((state) => state.setNeedsReconcile)
  const [reconcileDetail, setReconcileDetail] = useState('')
  const [reconcileReason, setReconcileReason] = useState<ReconcileReason>('uncertain')

  useEffect(() => {
    if (isTakeaway) {
      if (isDelivery) startDelivery()
      else startTakeaway()
      setMode('menu')
    }
  }, [isTakeaway, isDelivery, startTakeaway, startDelivery])

  useEffect(() => {
    if (!table || !isOrderReady || isContextLoading || context?.table?.name !== table) return
    if (initializedTable.current === table) return
    initializedTable.current = table
    setMode(context.order ? 'order' : 'menu')
  }, [table, isOrderReady, isContextLoading, context])

  useEffect(() => {
    canCancelOrder().then(setCancelAllowed).catch(() => setCancelAllowed(false))
  }, [])

  useEffect(() => {
    if (!selectedCustomer?.id) {
      setFavourites([])
      return
    }
    getCustomerFavouriteItems(selectedCustomer.id)
      .then((items) => {
        setFavourites(
          (items as Array<{ item_name?: string; item?: string; item_code?: string }>).slice(0, 8).map((fav) => {
            const code = fav.item_code || fav.item || ''
            const label = fav.item_name || code || t('serve.item')
            return {
              name: label,
              onSelect: () => {
                const menuItem = menuItems.find((m) => m.item === code || m.id === code)
                if (!menuItem || menuItem.disabled) {
                  setNotice(
                    menuItem?.disabled
                      ? t('serve.item_unavailable', { item: label })
                      : t('serve.item_off_menu', { item: label })
                  )
                  return
                }
                setNotice(null)
                void addToOrder({ ...menuItem, quantity: 1 })
              },
            }
          })
        )
      })
      .catch(() => setFavourites([]))
  }, [selectedCustomer?.id, menuItems, addToOrder])

  useEffect(() => {
    if (!captainOpen) return
    let cancelled = false
    setCaptainLoading(true)
    const branchName = posProfile?.branch
    if (!branchName) {
      setCaptainOptions([])
      setCaptainLoading(false)
      return
    }
    getBranchCaptains(branchName, {
      search: captainSearch,
      exclude: user?.name,
      limit: 20,
    })
      .then((rows) => {
        if (!cancelled) setCaptainOptions(rows)
      })
      .catch(() => {
        if (!cancelled) setCaptainOptions([])
      })
      .finally(() => {
        if (!cancelled) setCaptainLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [captainOpen, captainSearch, user?.name, posProfile?.branch])

  const total = activeOrders.reduce((sum, item) => sum + item.price * item.quantity, 0)
  const isInteractionDisabled = isOrderInteractionDisabled() || submitting || needsReconcile
  const canView = isTakeaway ? canTakeawayOrder : (permissions?.view ?? false)
  const canModify = isTakeaway ? canTakeawayOrder : (permissions?.modify ?? false)
  const profileAllowsRemove = Boolean(captainContext?.pos_profile?.remove_items)
  const canReduce = isTakeaway ? profileAllowsRemove : (permissions?.reduce_items ?? false)
  const canRemove = isTakeaway ? profileAllowsRemove : (permissions?.remove_items ?? false)
  const invoiceId = orderId ?? context?.order?.name ?? null
  const openBill = context?.order && context.order.name === invoiceId ? context.order : null
  const {
    totals: billTotals,
    otherBills,
    check: checkBill,
    retry: retryPaidOnline,
  } = usePaidOnline(
    invoiceId,
    posProfile?.name,
    isTakeaway || !table ? [] : [
          ...new Set([
            table,
            ...parseMergedWith(context?.order?.custom_merged_tables),
            ...parseMergedWith(context?.table?.merged_with as string | undefined),
          ]),
        ]
  )

  // A table can have a printed, unpaid bill and no order: show that bill first, not the menu.
  const otherBillShownRef = useRef<string | null>(null)
  useEffect(() => {
    if (!table || !otherBills?.length || otherBillShownRef.current === table) return
    otherBillShownRef.current = table
    if (activeOrders.length === 0) setMode('order')
  }, [table, otherBills, activeOrders.length])

  /**
   * Cancelling or splitting a bill the guest already paid online leaves money without a bill, so the
   * server is asked first, as the POS does. When it cannot say, the action waits too.
   */
  const isPaidOnlineClear = async (): Promise<boolean> => {
    setNotice(null)
    const paid = (await checkBill())?.paidOnline
    if (paid === 0) return true
    setNotice(paid === undefined ? t('paid_online.not_checked_help') : t('paid_online.action_blocked'))
    return false
  }

  // A network bill print ends after the request returns (PrintResultListener).
  // Refresh this order quietly so its billed state and actions are current.
  const refreshContextRef = useRef(refreshContext)
  refreshContextRef.current = refreshContext
  useEffect(() => {
    if (!invoiceId) return
    const onBillPrintResult = (event: Event) => {
      const detail = (event as CustomEvent<BillPrintResultDetail>).detail
      if (detail?.invoice !== invoiceId) return
      void refreshContextRef.current()
    }
    window.addEventListener(BILL_PRINT_RESULT_EVENT, onBillPrintResult)
    return () => window.removeEventListener(BILL_PRINT_RESULT_EVENT, onBillPrintResult)
  }, [invoiceId])
  const splitServerItems = context?.order?.items ?? []
  const splitEligible =
    Boolean(invoiceId) && canSplitBill(context?.order, splitServerItems, invoiceId)

  const handleOpenSplit = async () => {
    if (submitting || needsReconcile || !invoiceId) return
    if (hasUnsentDraft()) {
      setNotice(t('serve.split_update_first'))
      return
    }
    if (!splitEligible) {
      setNotice(t('serve.split_not_possible'))
      return
    }
    if (!(await isPaidOnlineClear())) return
    setSplitStale(false)
    setSplitOpen(true)
    // Silent refresh so the open Split dialog is not unmounted by isContextLoading.
    void refreshContext().then((fresh) => {
      if (!fresh) {
        setSplitStale(true)
      }
    })
  }

  /** Sending stops until the captain has seen what the server kept. `detail` is the server's own reason, if any. */
  const enterReconcileGate = (reason: ReconcileReason, detail = '') => {
    setNotice(null)
    setReconcileReason(reason)
    setReconcileDetail(detail)
    setNeedsReconcile(true)
  }

  /** Table only: replace local draft with server order after an explicit user action. */
  const reconcileFromServer = async () => {
    if (isTakeaway || !table) return
    setNotice(null)
    try {
      setSubmitting(true)
      await refetchContext()
      await loadTableOrder(table, { force: true })
      if (!mayClearReconcileGate({ isTakeaway: false, reloadSucceeded: true })) {
        return
      }
      setNeedsReconcile(false)
      showToast.success(t('serve.order_reloaded'))
    } catch (error) {
      // Fail closed: keep gate + draft
      console.error(error)
      setNotice(t('serve.reload_failed'))
    } finally {
      setSubmitting(false)
    }
  }

  const leaveWithoutResending = () => {
    clearTableOrder()
    setNeedsReconcile(false)
    navigate('/')
  }

  const handleSend = async () => {
    if (submitting || needsReconcile || !sendGuard.tryAcquire()) return
    setSubmitting(true)
    setNotice(null)
    try {
      if (!posProfile || !user?.name) {
        setNotice(t('serve.session_missing'))
        return
      }
      if (isTakeaway && !canTakeawayOrder) {
        setNotice(t('serve.takeaway_not_permitted'))
        return
      }
      if (!canModify) {
        setNotice(t('serve.lost_edit'))
        return
      }
      if (activeOrders.length === 0) {
        setNotice(t('serve.add_item_first'))
        return
      }
      if (!selectedCustomer?.id) {
        setNotice(t('serve.customer_first'))
        return
      }
      if (!isTakeaway && (!Number.isInteger(Number(noOfPax)) || Number(noOfPax) < 1)) {
        setNotice(t('serve.guests_first'))
        return
      }

      const menuCheck = validateCartAgainstMenu(activeOrders, menuItems)
      if (!menuCheck.ok) {
        setNotice(menuCheck.message)
        return
      }

      // Opening preflight + fresh modify permission (table only). Do not use
      // useCaptainContext().refetch — its isLoading unmounts Order via ServeRouteGuard.
      const openingPreflight = getCaptainContext()
        .then((ctx) => ({ ok: true as const, ctx }))
        .catch(() => ({ ok: false as const }))

      if (isTakeaway) {
        const opening = await openingPreflight
        if (opening.ok && opening.ctx.opening_state?.pos_open === false) {
          setNotice(t('serve.pos_closed'))
          return
        }
        // Reject / null opening_state: proceed — server is authoritative; blocking on a
        // transient network blip would be worse than the existing reconcile gate.
      } else {
        const [opening, freshContext] = await Promise.all([openingPreflight, refreshContext()])
        if (opening.ok && opening.ctx.opening_state?.pos_open === false) {
          setNotice(t('serve.pos_closed'))
          return
        }
        // Reject / null opening_state: proceed — server is authoritative; blocking on a
        // transient network blip would be worse than the existing reconcile gate.
        if (freshContext && !freshContext.permissions.modify) {
          setNotice(t('serve.lost_edit'))
          return
        }
      }

      setSubmitting(true)

      const orderData: SyncOrderRequest = {
        items: activeOrders.map((item) => ({
          item: item.id,
          item_name: item.name,
          rate: item.selectedVariant?.price || item.price,
          qty: item.quantity,
          comment: item.comment || undefined,
          // Same string the cart holds — never regenerate or derive from row name.
          reservation_line_key: item.reservationLineKey || item.uniqueId,
        })),
        no_of_pax: Number(noOfPax),
        pos_profile: posProfile.name,
        order_type: isTakeaway ? selectedOrderType || TAKEAWAY : DINE_IN,
        table: isTakeaway ? undefined : table,
        room: selectedRoom || undefined,
        customer: selectedCustomer.id,
        cashier: posProfile.cashier,
        owner: posProfile.owner,
        mode_of_payment: 'Cash',
        last_invoice: isUpdatingOrder ? orderId : null,
        last_modified_time: isUpdatingOrder ? lastModifiedTime || undefined : undefined,
        invoice: isUpdatingOrder ? orderId : null,
        waiter: user.name,
        comments: orderComment ?? '',
      }
      // Same id for the same payload until the server answers, so a retry after a
      // dropped response is recognised instead of creating a second invoice.
      orderData.request_id = sendGuard.requestIdFor(orderData)

      let result: Awaited<ReturnType<typeof syncOrder>>
      try {
        result = await syncOrder(orderData)
      } catch (error) {
        const thrown = classifySyncThrownError(error)
        // A definite failure rolled the order back; an unclear one keeps the id for a safe retry.
        if (thrown.kind === 'failure') sendGuard.settle()
        enterReconcileGate(thrown.kind, thrown.message)
        return
      }

      const outcome = classifySyncOutcome(result)
      if (outcome.kind === 'failure') {
        sendGuard.settle()
        enterReconcileGate('failure')
        return
      }
      if (outcome.kind === 'uncertain') {
        enterReconcileGate('uncertain')
        return
      }

      // Success only when backend returned invoice.as_dict() with name
      sendGuard.settle()
      clearTableOrder()
      const notSent = itemsNotSentToKitchen(result.message)
      if (notSent.length) {
        showToast.warning(t('serve.not_sent_to_kitchen', { items: notSent.join(', ') }), { autoClose: false })
      } else {
        showToast.success(isUpdatingOrder ? t('serve.order_updated') : t('serve.order_sent'))
      }
      navigate('/')
    } catch (error) {
      console.error(error)
      enterReconcileGate('uncertain')
    } finally {
      sendGuard.release()
      setSubmitting(false)
    }
  }

  // Plain helpers, not nested components: a nested component type remounts on every
  // render and wipes CustomerPicker search state (customer-picker-remount.test.tsx).
  const renderCustomerSection = () => (
    <>
      {canModify && (
        <CustomerPicker
          value={selectedCustomer}
          onChange={setSelectedCustomer}
          results={customerResults}
          searching={customerSearching}
          favourites={favourites}
          onSearch={(query) => {
            if (!query.trim()) {
              setCustomerResults([])
              return
            }
            setCustomerSearching(true)
            searchCustomers(query)
              .then((rows) => setCustomerResults(rows.map(parseCustomer)))
              .catch(() => {
                setCustomerResults([])
                setNotice(t('serve.customer_search_failed'))
              })
              .finally(() => setCustomerSearching(false))
          }}
          onCreate={async ({ name, phone }) => {
            const response = await addCustomer({ customer_name: name, mobile_number: phone })
            const created = response.data
            if (!created.name) {
              throw new Error(t('serve.customer_add_failed'))
            }
            return {
              id: created.name,
              name: created.customer_name,
              phone: created.mobile_number,
            }
          }}
          disabled={isInteractionDisabled}
          labels={{
            placeholder: t('serve.search_customer'),
            addNew: t('serve.add_customer'),
            nameLabel: t('serve.name'),
            phoneLabel: t('serve.phone'),
            addButton: t('common.add'),
            adding: t('serve.adding'),
            cancel: t('common.cancel'),
            changeLabel: t('common.change'),
            noResults: t('serve.no_customers'),
            searching: t('serve.searching'),
            createTitle: t('serve.new_customer'),
            invalidPhone: t('serve.invalid_phone'),
          }}
        />
      )}

      {canModify && (
        <AttachLoyaltyMember
          currentCustomerId={selectedCustomer?.id}
          onAttach={setSelectedCustomer}
          attached={loyaltyMember}
          onAttached={setLoyaltyMember}
          disabled={isInteractionDisabled}
        />
      )}

      {canModify && !isTakeaway && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-base text-foreground">{t('serve.guests')}</span>
          <div className="flex items-center gap-1" role="group" aria-label={t('serve.guests')}>
            <Button
              onClick={() => setNoOfPax(Math.max(1, Number(noOfPax) - 1))}
              variant="outline"
              size="icon"
              disabled={isInteractionDisabled || Number(noOfPax) <= 1}
              aria-label={t('serve.fewer_guests')}
            >
              <Minus className="h-5 w-5" aria-hidden />
            </Button>
            <span className="min-w-10 text-center text-lg font-semibold tabular-nums">{noOfPax}</span>
            <Button
              onClick={() => setNoOfPax(Number(noOfPax) + 1)}
              variant="outline"
              size="icon"
              disabled={isInteractionDisabled}
              aria-label={t('serve.more_guests')}
            >
              <Plus className="h-5 w-5" aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </>
  )

  const lineState = (key: string, itemCode: string) => ({
    imageUrl: menuItems.find((item) => item.item === itemCode || item.id === itemCode)?.image,
    open: openLine === key,
    onToggle: () => setOpenLine((current) => (current === key ? null : key)),
    disabled: isInteractionDisabled,
  })

  const renderOrderItems = () => {
    if (otherBills?.length && activeOrders.length === 0 && alreadyOrderedLines.length === 0) return null
    if (activeOrders.length === 0 && alreadyOrderedLines.length === 0 && reductionPendingLines.length === 0) {
      return (
        <div className="px-4 pt-4">
          <EmptyState
            icon={ClipboardList}
            title={t('serve.no_items')}
            description={canModify ? t('serve.no_items_help') : undefined}
          />
        </div>
      )
    }
    return (
      <>
        {alreadyOrderedLines.length > 0 && (
          <OrderSection title={t('serve.sent')}>
            {alreadyOrderedLines.map((line) => (
              <CaptainOrderLine
                key={`c-${line.uniqueId}`}
                line={line}
                variant="confirmed"
                {...lineState(`c-${line.uniqueId}`, line.id)}
                onIncrement={canModify ? () => updateQuantity(line.uniqueId, line.curQty + 1) : undefined}
                onDecrement={
                  canModify && canReduce && (canRemove || line.curQty > 1)
                    ? () => updateQuantity(line.uniqueId, Math.max(canRemove ? 0 : 1, line.curQty - 1))
                    : undefined
                }
                onRemove={canModify && canRemove ? () => removeFromOrder(line.uniqueId) : undefined}
                removeBlocked={canModify && !canRemove}
                onEditNote={canModify ? () => setNoteLine(line) : undefined}
              />
            ))}
          </OrderSection>
        )}
        {newOrChangedLines.length > 0 && (
          <OrderSection title={t('serve.new_items')}>
            {newOrChangedLines.map((line) => (
              <CaptainOrderLine
                key={`n-${line.uniqueId}`}
                line={line}
                variant="delta"
                {...lineState(`n-${line.uniqueId}`, line.id)}
                onIncrement={() => updateQuantity(line.uniqueId, line.curQty + 1)}
                onDecrement={() => {
                  if (line.curQty <= 1) removeFromOrder(line.uniqueId)
                  else updateQuantity(line.uniqueId, line.curQty - 1)
                }}
                onRemove={() => {
                  // Unsent line: drop it. Sent line increased: revert only the unsent increase.
                  if (line.baseQty === 0) removeFromOrder(line.uniqueId)
                  else updateQuantity(line.uniqueId, line.baseQty)
                }}
                onEditNote={() => setNoteLine(line)}
              />
            ))}
          </OrderSection>
        )}
        {reductionPendingLines.length > 0 && (
          <OrderSection title={t('serve.to_remove')}>
            {reductionPendingLines.map((line) => (
              <CaptainOrderLine
                key={`r-${line.uniqueId}`}
                line={line}
                variant="reduction"
                {...lineState(`r-${line.uniqueId}`, line.id)}
                onRestore={() => updateQuantity(line.uniqueId, Math.min(line.curQty + 1, line.baseQty))}
              />
            ))}
          </OrderSection>
        )}
      </>
    )
  }

  useToastsAbove(footerRef, `${mode}-${isOrderReady}-${isWide}`)

  const back = { label: t('common.back'), onClick: () => navigate('/') }
  const retry = { label: t('common.retry'), onClick: onRetry }

  // The error comes first: without a context the order never becomes ready, and the page would wait for ever.
  if (!isTakeaway && contextError) {
    return (
      <PageMessage
        title={t('serve.table_failed')}
        text={t('common.load_failed_help')}
        action={retry}
        secondary={back}
      />
    )
  }

  if (isTakeaway && !canTakeawayOrder) {
    return (
      <PageMessage
        title={t('serve.takeaway_not_permitted')}
        text={t('serve.ask_manager_access')}
        action={back}
      />
    )
  }

  if (!isTakeaway && !isContextLoading && context && !canView) {
    return (
      <PageMessage title={t('serve.table_not_permitted')} text={t('serve.ask_manager_access')} action={back} />
    )
  }

  if (!isTakeaway && (isContextLoading || !isOrderReady)) {
    return (
      <div className="min-h-dvh">
        <Spinner message={t('serve.loading_table')} />
      </div>
    )
  }

  // The table has an order, but it did not load: an empty cart here would look like a free table.
  if (!isTakeaway && context?.order && !orderId && loadError) {
    return (
      <PageMessage
        title={t('serve.table_failed')}
        text={t('common.load_failed_help')}
        action={retry}
        secondary={back}
      />
    )
  }

  const showSplitAction = Boolean(invoiceId) && (isTakeaway ? canModify : Boolean(permissions?.modify))
  // cancel_check is DocType-level; table orders also need server permissions.cancel
  // (billing + doc cancel). Otherwise Serve offers Cancel that cancel_order refuses.
  const showCancelAction = Boolean(
    cancelAllowed && invoiceId && (isTakeaway || permissions?.cancel)
  )

  const title = isDelivery
    ? t('serve.delivery')
    : isTakeaway
      ? t('serve.takeaway')
      : t('serve.table', { table: table ?? '' })
  const isBrowsing = canModify && !isWide && mode === 'menu'
  const hasLines = activeOrders.length > 0 || Boolean(invoiceId)
  const reconcile = needsReconcile ? reconcileBannerCopy({ isTakeaway, reason: reconcileReason }) : null

  const footer = (
    <div
      ref={footerRef}
      className="relative z-20 shrink-0 space-y-3 border-t border-border bg-card px-4 py-3 max-lg:pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
      data-testid="order-footer"
    >
      {reconcile && (
        <Notice
          tone="warning"
          action={
            reconcile.action === 'reload'
              ? { label: t('serve.reload_order'), onClick: () => void reconcileFromServer(), disabled: submitting }
              : { label: t('serve.leave_order'), onClick: leaveWithoutResending, disabled: submitting }
          }
        >
          {reconcileDetail && <strong className="block font-semibold">{reconcileDetail}</strong>}
          {reconcile.title}
        </Notice>
      )}
      {notice && (
        <Notice action={{ label: t('common.close'), onClick: () => setNotice(null) }}>{notice}</Notice>
      )}
      {hasLines && (
        <OrderTotals
          cartTotal={total}
          bill={invoiceId ? { payable: openBill ? billPayable(openBill) : total } : null}
          totals={billTotals}
          otherBills={otherBills}
          hasChanges={hasUnsentDraft()}
          onRetry={retryPaidOnline}
        />
      )}
      {canModify && (
        <Button
          className="w-full"
          size="xl"
          onClick={isBrowsing ? () => setMode('order') : handleSend}
          disabled={isInteractionDisabled || activeOrders.length === 0}
        >
          {submitting ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              {t('serve.sending')}
            </>
          ) : isBrowsing ? (
            t('serve.view_order')
          ) : isUpdatingOrder ? (
            t('serve.update')
          ) : (
            t('serve.send')
          )}
        </Button>
      )}
    </div>
  )

  const order = (
    <>
      {canModify && (
        // z-30 sits above the footer (z-20) so the customer search list can overlay it
        // instead of being clipped by the scrolling order.
        <div
          className="relative z-30 shrink-0 space-y-3 border-b border-border bg-card px-4 py-3"
          data-testid="order-customer-section"
        >
          {renderCustomerSection()}
        </div>
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-card pb-4"
        data-testid="order-items-scroll"
      >
        {otherBills && <OtherBills bills={otherBills} />}
        {renderOrderItems()}
        {canModify && (
          <div className="p-4">
            <Button
              variant="outline"
              className="h-auto min-h-12 w-full justify-start gap-3 whitespace-normal px-4 py-3 text-start text-base font-normal"
              disabled={isInteractionDisabled}
              onClick={() => setOrderNoteOpen(true)}
              aria-label={orderComment ? t('serve.edit_order_note') : t('serve.order_note')}
            >
              <MessageSquare className="h-5 w-5 shrink-0" aria-hidden />
              <span className="min-w-0 break-words">{orderComment || t('serve.order_note')}</span>
            </Button>
          </div>
        )}
      </div>
    </>
  )

  const menu = (
    <ServeMenu canAddItems={canModify && !isInteractionDisabled} canReduce={canReduce} canRemove={canRemove} />
  )

  return (
    // 100vh is taller than the visible area while a phone browser shows its toolbar, which
    // pushed the header and footer out of view. dvh tracks the visible height.
    <div className="flex h-dvh flex-col overflow-hidden bg-background">
      {/* z-40 keeps the "more" menu above the customer band (z-30) and the footer (z-20). */}
      <div
        className="relative z-40 shrink-0 border-b border-border bg-card px-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))]"
        data-testid="order-header"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <Button onClick={() => navigate('/')} variant="ghost" size="icon" aria-label={t('common.back')}>
              <ChevronLeft className="h-5 w-5 rtl:rotate-180" aria-hidden />
            </Button>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold leading-tight text-foreground">{title}</h1>
              <p className="text-13 text-muted-foreground">
                {isUpdatingOrder ? t('serve.open_order') : t('serve.new_order')}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <ServiceRequestsButton />
            <CaptainActionsMenu
              isOpen={isActionsOpen}
              onOpenChange={setIsActionsOpen}
              showReprintKot={!isTakeaway && Boolean(permissions?.reprint_kot)}
              onReprintKot={async () => {
                if (!invoiceId || submitting) return
                setNotice(null)
                setIsReprintingKot(true)
                try {
                  await reprintKot(invoiceId)
                  showToast.success(t('serve.kot_reprinted'))
                } catch (e) {
                  setNotice(apiErrorMessage(e, t('serve.kot_reprint_failed')))
                } finally {
                  setIsReprintingKot(false)
                }
              }}
              isReprintingKot={isReprintingKot}
              showTransferTable={
                !isTakeaway &&
                Boolean(permissions?.transfer_table) &&
                parseMergedWith(context?.order?.custom_merged_tables).length === 0
              }
              onTransferTable={async () => {
                if (submitting || !invoiceId || !table || !posProfile?.branch) return
                if (parseMergedWith(context?.order?.custom_merged_tables).length > 0) {
                  setNotice(t('serve.unmerge_first'))
                  return
                }
                setTransferLoading(true)
                setTransferOpen(true)
                try {
                  setTransferDestinations(await getVacantTablesForBranch(posProfile.branch, table))
                } catch (e) {
                  setTransferOpen(false)
                  setNotice(apiErrorMessage(e, t('serve.table_move_failed')))
                } finally {
                  setTransferLoading(false)
                }
              }}
              showTransferCaptain={!isTakeaway && Boolean(permissions?.transfer_captain)}
              onTransferCaptain={() => setCaptainOpen(true)}
              showPrintBill={!isTakeaway && Boolean(permissions?.print_bill)}
              onPrintBill={async () => {
                if (!invoiceId || !posProfile || submitting) return
              setNotice(null)
                setIsPrintingBill(true)
                // The print format does not show online payments, so the captain is told what is left.
                // The paper is out by then, so this does not wait for a slow check.
                const printedCheck = withTimeLimit(checkBill(), PRINT_WARNING_MS).catch(() => null)
                clearBillPrintFailure(table, invoiceId)
                try {
                  const transport = await printOrder({
                    orderId: invoiceId,
                    posProfile,
                    printFormat: resolvePrintFormat(context?.order ?? {}, posProfile.print_format),
                  })
                  // Network: CUPS only accepted the job; the table frees when it prints.
                  showToast.success(transport === 'network' ? t('serve.bill_sent') : t('serve.bill_printed'))
                  void printedCheck.then((printed) => {
                    if (printed?.paidOnline === 0) return
                    const due = billDue(printed?.payable ?? 0, printed?.paidOnline)
                    showToast.warning(
                      due.state === 'unknown'
                        ? t('paid_online.print_unknown')
                        : t('paid_online.print_full', {
                            paid: formatCurrency(due.paidOnline),
                            left: formatCurrency(due.toCollect),
                          }),
                      { autoClose: false }
                    )
                  })
                  // Back to the floor so the captain sees the table state; a failed print
                  // is reported by the realtime toast and the table stays occupied.
                  navigate('/')
                } catch (e) {
                  const reason = apiErrorMessage(e, '')
                setNotice(reason ? t('serve.bill_not_printed', { reason }) : t('serve.print_failed'))
                } finally {
                  setIsPrintingBill(false)
                }
              }}
              isPrintingBill={isPrintingBill}
              showCancel={showCancelAction}
              onCancel={async () => {
                if (await isPaidOnlineClear()) setCancelOpen(true)
              }}
              cancelDisabled={submitting}
              showSplit={showSplitAction}
              onSplit={() => void handleOpenSplit()}
              splitDisabled={submitting || needsReconcile || !splitEligible}
            />
          </div>
        </div>
        {canModify && !isWide && (
          <div className="mt-2 grid grid-cols-2 gap-2 px-2">
            {(['menu', 'order'] as const).map((key) => (
              <Button
                key={key}
                variant="tab"
                size="touch"
                className="text-base"
                data-selected={mode === key}
                aria-pressed={mode === key}
                onClick={() => setMode(key)}
              >
                {key === 'menu' ? t('serve.menu') : t('serve.order')}
              </Button>
            ))}
          </div>
        )}
        {(otherBills === null || Boolean(otherBills?.length)) && (
          <div className="mt-2 px-2">
            <OtherBillsNotice bills={otherBills} isNewOrder={!invoiceId} onRetry={retryPaidOnline} />
          </div>
        )}
      </div>

      {isWide && canModify ? (
        <div className="flex min-h-0 flex-1">
          <div className="min-h-0 min-w-0 flex-1">{menu}</div>
          <div className="flex min-h-0 w-96 shrink-0 flex-col border-s border-border">
            {order}
            {footer}
          </div>
        </div>
      ) : (
        <>
          {/* The menu grid or the order list is the only thing that scrolls, so the header, the
              customer band and the footer stay put. No overflow-hidden: it would clip the search list. */}
          <div className="flex min-h-0 flex-1 flex-col">{isBrowsing ? menu : order}</div>
          {(canModify || hasLines || notice) && footer}
        </>
      )}

      <CommentDialog
        open={orderNoteOpen}
        onOpenChange={setOrderNoteOpen}
        onSave={setOrderComment}
        initialComment={orderComment}
        title={t('serve.order_note')}
        label={t('serve.note')}
        placeholder={t('serve.order_note_placeholder')}
        cancelLabel={t('common.cancel')}
        saveLabel={t('common.save')}
      />

      <CommentDialog
        open={noteLine !== null}
        onOpenChange={(open) => !open && setNoteLine(null)}
        onSave={(comment) => {
          if (noteLine) updateItemComment(noteLine.uniqueId, comment)
        }}
        initialComment={noteLine?.comment || ''}
        title={t('serve.item_note')}
        label={t('serve.note')}
        placeholder={t('serve.item_note_placeholder')}
        cancelLabel={t('common.cancel')}
        saveLabel={t('common.save')}
      />

      <TablePickerDialog
        open={transferOpen}
        onOpenChange={setTransferOpen}
        sourceName={table || ''}
        options={transferDestinations.map((row) => ({
          name: row.name,
          room: row.restaurant_room,
        }))}
        loading={transferLoading}
        onConfirm={async (newTable) => {
          if (!table || !invoiceId || submitting) return
          const fresh = await refreshContext()
          if (fresh && !fresh.permissions.transfer_table) {
            throw new Error(t('serve.lost_transfer'))
          }
          setSubmitting(true)
          try {
            await tableTransfer(table, newTable, invoiceId)
            clearTableOrder()
            showToast.success(t('serve.table_moved', { table: newTable }))
            navigate('/')
          } catch (e) {
            throw new Error(apiErrorMessage(e, t('serve.table_move_failed')))
          } finally {
            setSubmitting(false)
          }
        }}
        labels={{
          title: t('serve.transfer_table'),
          description: t('serve.transfer_table_help'),
          currentLabel: t('serve.current_table'),
          searchPlaceholder: t('serve.search_tables'),
          empty: t('serve.no_free_tables'),
          cancel: t('common.cancel'),
          confirm: t('serve.move'),
          loading: t('ops.loading'),
          errorFallback: t('serve.table_move_failed'),
        }}
      />

      <UserPickerDialog
        open={captainOpen}
        onOpenChange={setCaptainOpen}
        options={captainOptions}
        loading={captainLoading}
        search={captainSearch}
        onSearchChange={setCaptainSearch}
        onConfirm={async (newCaptain) => {
          if (!invoiceId || submitting) return
          const fresh = await refreshContext()
          if (fresh && !fresh.permissions.transfer_captain) {
            throw new Error(t('serve.lost_transfer'))
          }
          setSubmitting(true)
          try {
            await captainTransfer(
              context?.assignment?.waiter || context?.order?.waiter || user?.name || '',
              newCaptain,
              invoiceId
            )
            clearTableOrder()
            showToast.success(t('serve.captain_moved'))
            navigate('/')
          } catch (e) {
            throw new Error(apiErrorMessage(e, t('serve.captain_move_failed')))
          } finally {
            setSubmitting(false)
          }
        }}
        labels={{
          title: t('serve.transfer_captain'),
          description: t('serve.transfer_captain_help'),
          searchPlaceholder: t('serve.search_captains'),
          empty: t('serve.no_captains'),
          cancel: t('common.cancel'),
          confirm: t('serve.give'),
          loading: t('ops.loading'),
          errorFallback: t('serve.captain_move_failed'),
        }}
      />

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title={t('serve.cancel_order')}
        description={t('serve.cancel_help')}
        cancelLabel={t('serve.keep_order')}
        loadingLabel={t('serve.cancelling')}
        isSubmitting={submitting}
        confirmVariant="danger"
        confirmLabel={t('serve.cancel_order')}
        onConfirm={async () => {
          if (!invoiceId || submitting) return
          setSubmitting(true)
          try {
            // The guest may have paid while the dialog was open.
            if (!(await isPaidOnlineClear())) {
              setCancelOpen(false)
              return
            }
            await cancelOrder(invoiceId, 'Cancelled from Serve')
            clearTableOrder()
            showToast.success(t('serve.order_cancelled'))
            navigate('/')
          } catch (e) {
            setCancelOpen(false)
            setNotice(apiErrorMessage(e, t('serve.cancel_failed')))
          } finally {
            setSubmitting(false)
          }
        }}
      />

      {invoiceId && (
        <SplitOrderDialog
          open={splitOpen}
          onOpenChange={setSplitOpen}
          invoiceId={invoiceId}
          warning={splitStale ? t('serve.split_stale') : null}
          items={splitServerItems.map((item) => ({
            name: item.name,
            item_name: item.item_name,
            qty: item.qty,
            item_code: item.item_code,
            rate: item.rate,
          }))}
          customerId={selectedCustomer?.id}
          onSuccess={() => {
            showToast.success(t('serve.split_done'))
            clearTableOrder()
            navigate('/')
          }}
        />
      )}
    </div>
  )
}

function OrderSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="px-4 pb-1 pt-4 text-13 font-semibold text-muted-foreground">{title}</h2>
      <div className="divide-y divide-border">{children}</div>
    </section>
  )
}
