import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { LogOut, RotateCw, Square } from 'lucide-react'
import { applyTableOccupancyUpdate, subscribeTableOccupancy, type TableOccupancyUpdate } from '@ury/core'
import {
  Button,
  ConfirmDialog,
  EmptyState,
  MultiSelectTableDialog,
  Spinner,
  showToast,
  TablePickerDialog,
  UserPickerDialog,
} from '@ury/ui'
import { t } from '../i18n'
import { useRootStore } from '../store/root-store'
import { useCaptainContext } from '../hooks/useCaptainContext'
import { useServeStore } from '../store/serve-store'
import {
  getRooms,
  getTables,
  getVacantTablesForBranch,
  mergeTablesBatch,
  resolveAllowedRooms,
  unmergeTables,
  type Room,
  type Table,
} from '../lib/table-api'
import {
  getMergeGroupMembers,
  getTableMergeActions,
  filterFloorTables,
  isTableOccupied,
  sortTablesByMergeGroups,
} from '../lib/table-utils'
import {
  getActiveTableOrders,
  withPaidOnline,
  getBranchCaptains,
  getUserFullNames,
  type ActiveTableOrder,
  type BranchCaptain,
} from '../lib/captain-table-api'
import { CHECK_LIMIT_MS, getOpenBillsPaidOnline } from '../lib/prepaid-api'
import { withTimeLimit } from '../lib/time-limit'
import { useAutoRefresh } from '../hooks/useAutoRefresh'
import {
  ATTENTION_CLOCK_MS,
  fetchServerTimeOffsetMs,
  resolveAttentionThresholdMinutes,
} from '../lib/table-attention'
import { captainTransfer, tableTransfer } from '../lib/order-api'
import { isUnanswered, sendDestination } from '../lib/sync-outcome'
import { useBillPrintFailures } from '../lib/bill-print-failures'
import { BILL_PRINT_RESULT_EVENT } from '../lib/bill-print-events'
import CaptainTableCard, { type CaptainTableOwnership } from '../components/CaptainTableCard'
import { Notice } from '../components/Notice'
import { DiscardDialog } from '../components/DiscardDialog'
import { PageMessage } from '../components/PageMessage'
import { ServiceRequestsButton } from '../components/ServiceRequests'
import { useToastsAbove } from '../hooks/useScreen'
import { apiErrorMessage } from '../lib/api-error'
import { OperationalTools } from '../operations'

const isNotChecked = (order?: ActiveTableOrder) =>
  Boolean(order && [order, ...(order.otherBills ?? [])].some((bill) => bill.paidOnline === null))

export default function TablesPage() {
  const navigate = useNavigate()
  const {
    context,
    capabilities,
    branch,
    rooms: assignedRooms,
    isLoading: contextLoading,
    error: contextError,
    refetch,
  } = useCaptainContext()
  const {
    draftTable,
    discardDraft,
    startTakeaway,
    startDelivery,
    getDraftDestination,
    pendingSend,
    refusedSend,
    posProfile,
    lastBrowsedRoom,
    setLastBrowsedRoom,
  } = useServeStore()
  const logoutUser = useRootStore((s) => s.logoutUser)

  const currentUser = context?.user ?? null
  const canAccessOther = Boolean(capabilities?.canAccessOtherCaptainsTables)
  const canTransferCaptain = Boolean(capabilities?.canTransferCaptain)
  const hasTableTransferRole = Boolean(capabilities?.canTransferTable)
  const multipleCashier = Boolean(context?.pos_profile?.custom_enable_multiple_cashier)

  // Attention badge threshold comes from the REAL cached POS Profile in the
  // serve store (`getCombinedPosProfile()` → `tableAttention`), NOT from
  // `useCaptainContext`'s capability shim, whose `tableAttention: 0` is a
  // placeholder. Positive minutes only — otherwise the feature stays off.
  const attentionThresholdMinutes = resolveAttentionThresholdMinutes(posProfile?.tableAttention)

  const [selectedRoom, setSelectedRoom] = useState<string | null>(null)
  const [branchRooms, setBranchRooms] = useState<Room[]>([])
  const [roomsLoading, setRoomsLoading] = useState(false)
  const [roomsFailed, setRoomsFailed] = useState(false)
  const [roomsReloadKey, setRoomsReloadKey] = useState(0)
  const [roomTables, setRoomTables] = useState<Table[]>([])
  const [activeOrders, setActiveOrders] = useState<Map<string, ActiveTableOrder>>(new Map())
  // `disabled=1` blocks NEW selection: free disabled tables leave the grid, the ones with an open order stay.
  const tables = useMemo(
    () => sortTablesByMergeGroups(filterFloorTables(roomTables, (name) => activeOrders.has(name))),
    [roomTables, activeOrders]
  )
  const [ordersLoaded, setOrdersLoaded] = useState(false)
  const [ordersFailed, setOrdersFailed] = useState(false)
  const [ownerNames, setOwnerNames] = useState<Map<string, string>>(new Map())
  const [tablesLoading, setTablesLoading] = useState(false)
  const [tablesFailed, setTablesFailed] = useState(false)
  const notice = useServeStore((state) => state.tablesNotice)
  const setNotice = useServeStore((state) => state.setTablesNotice)
  // A message about a send is old as soon as that send has moved on.
  const lastSend = useRef(pendingSend ?? refusedSend)
  useEffect(() => {
    const send = pendingSend ?? refusedSend
    if (send !== lastSend.current) setNotice(null)
    lastSend.current = send
  }, [pendingSend, refusedSend, setNotice])
  const [discardOpen, setDiscardOpen] = useState(false)
  const [updateFirst, setUpdateFirst] = useState<{ table: string; action: 'move' | 'hand_over' } | null>(null)
  const [mergeSource, setMergeSource] = useState<Table | null>(null)
  const [unmergeSource, setUnmergeSource] = useState<Table | null>(null)
  const [unmergeSubmitting, setUnmergeSubmitting] = useState(false)
  const printFailures = useBillPrintFailures()
  const [menuOpenForTable, setMenuOpenForTable] = useState<string | null>(null)
  /** Pending navigation target after draft discard confirm (`takeaway` or table name). */
  const [pendingDestination, setPendingDestination] = useState<string | null>(null)

  const [transferSource, setTransferSource] = useState<Table | null>(null)
  const [transferInvoiceName, setTransferInvoiceName] = useState<string | null>(null)
  const [transferDestinations, setTransferDestinations] = useState<Table[]>([])
  const [transferLoading, setTransferLoading] = useState(false)
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)

  const [captainTransferSource, setCaptainTransferSource] = useState<{
    table: Table
    invoiceName: string
    currentCaptain: string
  } | null>(null)
  const [captainOptions, setCaptainOptions] = useState<BranchCaptain[]>([])
  const [captainLoading, setCaptainLoading] = useState(false)
  const [captainSearch, setCaptainSearch] = useState('')

  const roomsRequestIdRef = useRef(0)
  const tablesRequestIdRef = useRef(0)
  const ordersRequestIdRef = useRef(0)
  const loadedRoomRef = useRef<string | null>(null)

  useToastsAbove()

  const loadBranchRooms = useCallback(async (branchName: string) => {
    const requestId = ++roomsRequestIdRef.current
    setRoomsLoading(true)
    setRoomsFailed(false)
    try {
      const fetched = await getRooms(branchName)
      if (requestId !== roomsRequestIdRef.current) return
      setBranchRooms(fetched)
    } catch (err) {
      if (requestId !== roomsRequestIdRef.current) return
      setBranchRooms([])
      console.error(err)
      setRoomsFailed(true)
    } finally {
      if (requestId === roomsRequestIdRef.current) {
        setRoomsLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!branch) return
    void loadBranchRooms(branch)
  }, [branch, roomsReloadKey, loadBranchRooms])

  const selectableRooms = useMemo(
    () =>
      resolveAllowedRooms({
        multipleCashier,
        assignedRooms: assignedRooms.map((room) => ({
          name: room.name ?? null,
          branch: room.branch,
        })),
        branchRooms,
      }),
    [multipleCashier, assignedRooms, branchRooms]
  )

  useEffect(() => {
    if (selectableRooms.length === 0) {
      setSelectedRoom(null)
      return
    }
    if (selectedRoom && selectableRooms.some((room) => room.name === selectedRoom)) {
      return
    }
    const browsedRoom =
      selectableRooms.find((room) => room.name === lastBrowsedRoom) ?? null
    const assignedName = assignedRooms.find((room) => room.name)?.name ?? null
    const defaultRoom =
      browsedRoom ?? selectableRooms.find((room) => room.name === assignedName) ?? selectableRooms[0]
    setSelectedRoom(defaultRoom.name)
  }, [selectableRooms, assignedRooms, selectedRoom, lastBrowsedRoom])

  const loadTables = useCallback(async (roomName: string) => {
    const requestId = ++tablesRequestIdRef.current
    setTablesLoading(true)
    setTablesFailed(false)
    // Another room: nothing on screen is about it. The same room keeps its tables while it refreshes.
    if (loadedRoomRef.current !== roomName) setRoomTables([])
    loadedRoomRef.current = roomName
    try {
      const fetched = await getTables(roomName)
      if (requestId !== tablesRequestIdRef.current) return
      setRoomTables(fetched)
    } catch {
      if (requestId !== tablesRequestIdRef.current) return
      setTablesFailed(true)
    } finally {
      if (requestId === tablesRequestIdRef.current) {
        setTablesLoading(false)
      }
    }
  }, [])

  /** What the last check said, by invoice, so a refresh does not blank the amounts while it asks again. */
  const paidOnlineRef = useRef<(invoice: string) => number | null | undefined>(() => undefined)
  const ordersAnsweredRef = useRef(0)
  const paidAnsweredRef = useRef(0)
  const ownerNamesRef = useRef(new Map<string, string>())

  const loadOwnerNames = useCallback(async (orders: Map<string, ActiveTableOrder>) => {
    const missing = [...orders.values()].map((order) => order.waiter).filter((name) => !ownerNamesRef.current.has(name))
    if (missing.length === 0) return
    try {
      const names = await getUserFullNames(missing)
      // A user the server does not return is not asked for again.
      const answered = missing.map((name) => [name, names.get(name) ?? name] as const)
      ownerNamesRef.current = new Map([...ownerNamesRef.current, ...answered])
      setOwnerNames(ownerNamesRef.current)
    } catch (err) {
      // The cards show the time alone.
      console.error(err)
    }
  }, [])

  const loadActiveOrders = useCallback(async (branchName: string) => {
    const request = ++ordersRequestIdRef.current
    // An answer counts when nothing newer came before it. Waiting for the last request only would show nothing
    // in a room where the tables change faster than the check answers.
    const isNews = (answered: { current: number }) => {
      if (request <= answered.current) return false
      answered.current = request
      return true
    }
    // Both start now, but the tables do not wait for the online payments.
    const paidCheck = getOpenBillsPaidOnline().catch((err) => {
      console.error('Could not check the online payments', err)
      return null
    })
    let orders: Map<string, ActiveTableOrder>
    try {
      orders = await withTimeLimit(getActiveTableOrders(branchName), CHECK_LIMIT_MS)
    } catch (err) {
      if (!isNews(ordersAnsweredRef)) return
      console.error(err)
      setOrdersFailed(true)
      // The amounts on screen may be old, and a guest may have paid online since. An older check does not change that.
      if (isNews(paidAnsweredRef)) paidOnlineRef.current = () => null
      setActiveOrders((current) => withPaidOnline(current, () => null))
      return
    }
    if (isNews(ordersAnsweredRef)) {
      setActiveOrders(withPaidOnline(orders, paidOnlineRef.current))
      setOrdersLoaded(true)
      setOrdersFailed(false)
      void loadOwnerNames(orders)
    }

    const paid = await paidCheck
    if (!isNews(paidAnsweredRef)) return
    const asked = new Set([...orders.values()].flatMap((order) => [order, ...(order.otherBills ?? [])]).map((bill) => bill.invoiceName))
    // A bill that came after this check is still being checked; one the server left out could not be.
    paidOnlineRef.current = (invoice) =>
      paid === null ? null : (paid.get(invoice) ?? (asked.has(invoice) ? null : undefined))
    setActiveOrders((current) => withPaidOnline(current, paidOnlineRef.current))
  }, [loadOwnerNames])

  const refreshSelectedRoom = useCallback(() => {
    if (selectedRoom) void loadTables(selectedRoom)
    if (branch) void loadActiveOrders(branch)
  }, [selectedRoom, branch, loadTables, loadActiveOrders])

  useEffect(() => {
    if (selectedRoom) void loadTables(selectedRoom)
    if (branch) void loadActiveOrders(branch)
  }, [selectedRoom, branch, loadTables, loadActiveOrders])

  const tablesRef = useRef<Table[]>([])
  const loadTablesRef = useRef(loadTables)
  const loadActiveOrdersRef = useRef(loadActiveOrders)
  const refreshSelectedRoomRef = useRef(refreshSelectedRoom)

  useEffect(() => {
    tablesRef.current = roomTables
    loadTablesRef.current = loadTables
    loadActiveOrdersRef.current = loadActiveOrders
    refreshSelectedRoomRef.current = refreshSelectedRoom
  }, [roomTables, loadTables, loadActiveOrders, refreshSelectedRoom])

  useEffect(() => {
    if (!selectedRoom) return

    const handleOccupancyUpdate = (payload: TableOccupancyUpdate) => {
      if (payload.restaurant_room !== selectedRoom) return
      const result = applyTableOccupancyUpdate(tablesRef.current, payload)
      if (!result.found) {
        void loadTablesRef.current(selectedRoom)
        if (branch) void loadActiveOrdersRef.current(branch)
        return
      }
      if (!result.changed) return

      tablesRef.current = result.tables
      setRoomTables(result.tables)
      if (branch) void loadActiveOrdersRef.current(branch)
    }

    const reconcile = () => refreshSelectedRoomRef.current()
    const unsubscribe = subscribeTableOccupancy(handleOccupancyUpdate, reconcile)
    return unsubscribe
  }, [selectedRoom, branch])

  // A guest can pay online at any moment, and no event says so.
  useAutoRefresh((cameBack) => {
    if (cameBack) refreshSelectedRoom()
    else if (branch) void loadActiveOrders(branch)
  }, Boolean(selectedRoom))

  // A bill print finished: reload so the table shows its new (billed) state.
  useEffect(() => {
    const onBillPrintResult = () => refreshSelectedRoomRef.current()
    window.addEventListener(BILL_PRINT_RESULT_EVENT, onBillPrintResult)
    return () => window.removeEventListener(BILL_PRINT_RESULT_EVENT, onBillPrintResult)
  }, [])

  // Attention/elapsed clock, independent of occupancy synchronization: this
  // clock ticks "now" at least every 30 s and immediately when the tab becomes
  // visible again, so elapsed minutes and the attention badge keep moving even
  // when no new data arrived. No API calls — one fixed offset against the
  // device clock, fetched once per screen load from the existing server-time
  // endpoint (safe fallback: 0, i.e. trust the device clock).
  const [serverTimeOffsetMs, setServerTimeOffsetMs] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    let cancelled = false
    void fetchServerTimeOffsetMs().then((offset) => {
      if (!cancelled) setServerTimeOffsetMs(offset)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const tick = () => setNowMs(Date.now())
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') tick()
    }
    const intervalId = window.setInterval(tick, ATTENTION_CLOCK_MS)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  useEffect(() => {
    if (!captainTransferSource || !branch) return
    let cancelled = false
    setCaptainLoading(true)
    getBranchCaptains(branch, {
      search: captainSearch,
      exclude: currentUser ?? undefined,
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
  }, [captainTransferSource, captainSearch, currentUser, branch])

  const resolveOwnership = useCallback(
    (table: Table, order: ActiveTableOrder | undefined): CaptainTableOwnership => {
      if (table.occupied !== 1) return 'free'
      if (!order) return 'occupied-unknown'
      return order.waiter === currentUser ? 'mine' : 'other'
    },
    [currentUser]
  )

  const navigateToDestination = (destination: string) => {
    if (destination === 'takeaway') {
      startTakeaway()
      navigate('/takeaway')
      return
    }
    if (destination === 'delivery') {
      startDelivery()
      navigate('/delivery')
      return
    }
    navigate(`/table/${destination}`)
  }

  /** Where the unsent changes belong; a refused order counts also when its cart equals the saved one. */
  const unsentDestination = refusedSend ? sendDestination(refusedSend.request) : getDraftDestination()

  /** Moving the order would leave its unsent changes behind. */
  const isHeldForUpdate = (table: Table, action: 'move' | 'hand_over') => {
    if (table.name !== unsentDestination) return false
    if (pendingSend) setNotice(t('serve.unclear_elsewhere', { order: draftLabel(table.name) }))
    else setUpdateFirst({ table: table.name, action })
    return true
  }

  const openDestination = (destination: string) => {
    setNotice(null)
    const draftDest = unsentDestination

    if (pendingSend) {
      if (draftDest === destination) {
        navigateToDestination(destination)
        return
      }
      // Uncertain sync: require explicit leave/discard from the order screen — never auto-discard here.
      setNotice(t('serve.unclear_elsewhere', { order: draftLabel(draftDest) }))
      return
    }

    if (draftDest && draftDest !== destination) {
      setPendingDestination(destination)
      return
    }

    navigateToDestination(destination)
  }

  const openTable = (tableName: string) => {
    openDestination(tableName)
  }

  const openTakeaway = () => {
    openDestination('takeaway')
  }

  const openDelivery = () => {
    openDestination('delivery')
  }

  const handleTableTap = (table: Table, order: ActiveTableOrder | undefined) => {
    const ownership = resolveOwnership(table, order)
    // Elevated access only when backend-derived capabilities say so
    // (`canCaptainTransfer` / billing → canAccessOtherCaptainsTables).
    // While the orders are not known, the order page asks the server who may open the table.
    const isUnknown = ownership === 'occupied-unknown' && !ordersLoaded
    if (ownership === 'free' || ownership === 'mine' || canAccessOther || isUnknown) {
      openTable(table.name)
      return
    }
    const ownerName = order ? ownerNames.get(order.waiter) ?? order.waiter : null
    setNotice(ownerName ? t('serve.table_with', { name: ownerName }) : t('serve.table_taken'))
  }

  const validateActiveOrder = (order: ActiveTableOrder | undefined) => {
    if (!order?.invoiceName) {
      throw new Error(t('serve.no_order'))
    }
    if (order.invoicePrinted) {
      throw new Error(t('serve.already_billed'))
    }
    return order
  }

  const handleOpenTransferTable = async (table: Table) => {
    setMenuOpenForTable(null)
    setNotice(null)
    if (getMergeGroupMembers(table, tables).length > 1) {
      setNotice(t('serve.unmerge_first'))
      return
    }
    if (isHeldForUpdate(table, 'move')) return
    if (!branch) {
      setNotice(t('serve.table_move_failed'))
      return
    }

    const order = activeOrders.get(table.name)
    setTransferSource(table)
    setTransferInvoiceName(null)
    setTransferDestinations([])
    setTransferLoading(true)
    try {
      const active = validateActiveOrder(order)
      setTransferDestinations(await getVacantTablesForBranch(branch, table.name))
      setTransferInvoiceName(active.invoiceName)
    } catch (err) {
      setTransferSource(null)
      setTransferInvoiceName(null)
      setTransferDestinations([])
      setNotice(apiErrorMessage(err, t('serve.table_move_failed')))
    } finally {
      setTransferLoading(false)
    }
  }

  const handleOpenCaptainTransfer = (table: Table) => {
    setMenuOpenForTable(null)
    setNotice(null)
    if (isHeldForUpdate(table, 'hand_over')) return
    try {
      const order = validateActiveOrder(activeOrders.get(table.name))
      if (!order.waiter) {
        throw new Error(t('serve.no_order'))
      }
      setCaptainSearch('')
      setCaptainTransferSource({
        table,
        invoiceName: order.invoiceName,
        currentCaptain: order.waiter,
      })
    } catch (err) {
      setNotice(apiErrorMessage(err, t('serve.captain_move_failed')))
    }
  }

  const retryFailedLoad = () => {
    if (roomsFailed && branch) {
      setRoomsReloadKey((key) => key + 1)
    }
    if (contextError) {
      void refetch()
    }
  }

  const mergeOptions = useMemo(() => {
    if (!mergeSource) return []
    const cluster = new Set(getMergeGroupMembers(mergeSource, tables))
    return tables
      .filter(
        (table) =>
          !cluster.has(table.name) &&
          // The server refuses an occupied table. It does not refuse one with a printed bill, so this does.
          !isTableOccupied(table) &&
          !activeOrders.has(table.name)
      )
      .map((table) => ({ name: table.name }))
  }, [mergeSource, tables, activeOrders])

  const paidOnlineUnchecked =
    ordersFailed ||
    tables.some((table) => isNotChecked(activeOrders.get(table.name)))

  const isLoading = contextLoading || (roomsLoading && selectableRooms.length === 0 && !roomsFailed)

  if (isLoading) {
    return (
      <div className="min-h-dvh">
        <Spinner message={t('serve.loading_tables')} />
      </div>
    )
  }

  if (contextError || roomsFailed) {
    return (
      <PageMessage
        title={t('serve.tables_failed')}
        text={contextError || t('common.load_failed_help')}
        action={{ label: t('common.retry'), onClick: retryFailedLoad }}
      />
    )
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <div className="sticky top-0 z-30 space-y-3 border-b border-border bg-card px-4 pb-3 pt-[calc(0.5rem+env(safe-area-inset-top))]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="min-w-0 truncate text-lg font-semibold text-foreground">{t('serve.tables')}</h1>
          {capabilities?.canTakeawayOrder && (
            <div className="order-last grid basis-full grid-cols-2 gap-2 sm:order-none sm:flex sm:basis-auto">
              <Button variant="outline" size="touch" className="text-base sm:px-6" onClick={openTakeaway}>
                {t('serve.takeaway')}
              </Button>
              <Button variant="outline" size="touch" className="text-base sm:px-6" onClick={openDelivery}>
                {t('serve.delivery')}
              </Button>
            </div>
          )}
          <div className="-me-2 ms-auto flex shrink-0 items-center gap-1">
            <ServiceRequestsButton />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('common.refresh')}
              onClick={refreshSelectedRoom}
            >
              <RotateCw className="h-5 w-5" aria-hidden />
            </Button>
            {currentUser && context?.pos_profile?.name && (
              <OperationalTools
                user={currentUser}
                posProfile={context.pos_profile.name}
                branch={branch ?? undefined}
                extraItems={[
                  {
                    key: 'logout',
                    label: t('serve.logout'),
                    icon: LogOut,
                    onSelect: () => setLogoutConfirmOpen(true),
                  },
                ]}
              />
            )}
          </div>
        </div>

        {selectableRooms.length > 0 && (
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4">
            {selectableRooms.map((room) => (
              <Button
                key={room.name}
                variant="tab"
                size="touch"
                data-selected={selectedRoom === room.name}
                aria-pressed={selectedRoom === room.name}
                className="shrink-0"
                onClick={() => {
                  setNotice(null)
                  setSelectedRoom(room.name)
                  setLastBrowsedRoom(room.name)
                }}
              >
                {room.name}
              </Button>
            ))}
          </div>
        )}

        {unsentDestination && !pendingSend && (
          <Notice
            tone="warning"
            action={{
              label: t('serve.open_unclear', { order: draftLabel(unsentDestination) }),
              onClick: () => navigateToDestination(unsentDestination!),
            }}
            secondary={{ label: t('serve.discard_changes'), onClick: () => setDiscardOpen(true) }}
          >
            <strong className="block font-semibold">
              {t(refusedSend ? 'serve.refused_title' : 'serve.unsent_title', { order: draftLabel(unsentDestination) })}
            </strong>
            {refusedSend && <span className="block">{refusedSend.detail || t('serve.refused_no_reason')}</span>}
            {t(refusedSend ? 'serve.refused_help' : 'serve.unsent_help')}
          </Notice>
        )}
        {pendingSend?.unclear && !notice && (
          <Notice
            tone="warning"
            action={{
              label: t('serve.open_unclear', { order: draftLabel(getDraftDestination()) }),
              onClick: () => navigateToDestination(getDraftDestination()!),
            }}
          >
            {t('serve.unclear_order', { order: draftLabel(getDraftDestination()) })}
          </Notice>
        )}
        {notice && (
          <Notice tone="warning" action={{ label: t('common.close'), onClick: () => setNotice(null) }}>
            {notice}
          </Notice>
        )}
        {tablesFailed && tables.length > 0 && (
          <Notice tone="warning" action={{ label: t('common.retry'), onClick: refreshSelectedRoom }}>
            {t('serve.tables_stale')}
          </Notice>
        )}
      </div>

      {/* The room below the last row lets a toast pass without hiding a table. */}
      <div className="flex flex-1 flex-col gap-3 p-4 pb-24">
        {paidOnlineUnchecked && !tablesFailed && (
          <Notice
            tone="warning"
            action={{ label: t('common.retry'), onClick: () => branch && void loadActiveOrders(branch) }}
          >
            {ordersFailed && ordersLoaded && <span className="block">{t('serve.tables_stale')}</span>}
            {t('paid_online.not_checked_help')}
          </Notice>
        )}
        {selectableRooms.length === 0 ? (
          <EmptyState icon={Square} title={t('serve.no_rooms')} description={t('serve.no_rooms_help')} />
        ) : tablesFailed && tables.length === 0 ? (
          <Notice action={{ label: t('common.retry'), onClick: refreshSelectedRoom }}>
            <strong className="block font-semibold">{t('serve.tables_failed')}</strong>
            {t('common.load_failed_help')}
          </Notice>
        ) : tablesLoading && tables.length === 0 ? (
          <div className="min-h-64">
            <Spinner message={t('serve.loading_tables')} />
          </div>
        ) : tables.length === 0 ? (
          <EmptyState icon={Square} title={t('serve.no_tables')} />
        ) : (
          <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {tables.map((table) => {
              const order = activeOrders.get(table.name)
              const ownership = resolveOwnership(table, order)
              const mergePartners = getMergeGroupMembers(table, tables).filter((n) => n !== table.name)
              const { showMerge, showUnmerge } = getTableMergeActions(table, tables)
              const canTransferTable =
                hasTableTransferRole &&
                table.occupied === 1 &&
                getMergeGroupMembers(table, tables).length <= 1
              const printFailure =
                table.occupied === 1 && !order?.invoicePrinted
                  ? printFailures[table.name] ??
                    Object.values(printFailures).find((f) => f.invoice === order?.invoiceName)
                  : undefined
              return (
                <CaptainTableCard
                  key={table.name}
                  printError={printFailure?.reason}
                  table={table}
                  hasUnsent={table.name === unsentDestination && !pendingSend}
                  order={order}
                  ownership={ownership}
                  ownerName={ownership === 'mine' ? undefined : ownerNames.get(order?.waiter ?? '')}
                  mergePartners={mergePartners}
                  attentionThresholdMinutes={attentionThresholdMinutes}
                  serverNowMs={nowMs + serverTimeOffsetMs}
                  onTap={() => handleTableTap(table, order)}
                  menuOpen={menuOpenForTable === table.name}
                  onMenuOpenChange={(open) => setMenuOpenForTable(open ? table.name : null)}
                  onMerge={showMerge && ordersLoaded ? () => setMergeSource(table) : undefined}
                  onUnmerge={showUnmerge ? () => setUnmergeSource(table) : undefined}
                  canUnmerge={showUnmerge}
                  onTransferTable={
                    canTransferTable ? () => void handleOpenTransferTable(table) : undefined
                  }
                  onTransferCaptain={
                    canTransferCaptain ? () => handleOpenCaptainTransfer(table) : undefined
                  }
                  showCaptainTransfer={canTransferCaptain}
                />
              )
            })}
          </div>
        )}
      </div>

      {mergeSource && (
        <MultiSelectTableDialog
          open={Boolean(mergeSource)}
          onOpenChange={(open) => !open && setMergeSource(null)}
          sourceName={mergeSource.name}
          options={mergeOptions}
          onConfirm={async (names) => {
            // Table merge only — `merge_tables_batch` (never bill merge).
            try {
              await mergeTablesBatch(mergeSource.name, names)
            } catch (err) {
              setMergeSource(null)
              setNotice(apiErrorMessage(err, t('serve.merge_failed')))
              throw err
            }
            if (selectedRoom) void loadTables(selectedRoom)
          }}
          labels={{
            title: t('serve.merge_with', { table: mergeSource.name }),
            description: t('serve.merge_help'),
            empty: t('serve.merge_empty'),
            cancel: t('common.cancel'),
            confirm: t('serve.merge'),
            merging: t('serve.merging'),
            done: t('serve.merged'),
            selectedCount: (n) => t('serve.n_selected', { n }),
          }}
        />
      )}

      {unmergeSource && (
        <ConfirmDialog
          open={Boolean(unmergeSource)}
          onOpenChange={(open) => !open && setUnmergeSource(null)}
          title={t('serve.unmerge_tables')}
          description={t('serve.unmerge_help', { tables: getMergeGroupMembers(unmergeSource, tables).join(', ') })}
          confirmLabel={t('serve.unmerge')}
          cancelLabel={t('common.cancel')}
          loadingLabel={t('ops.loading')}
          isSubmitting={unmergeSubmitting}
          onConfirm={async () => {
            setUnmergeSubmitting(true)
            try {
              await unmergeTables(unmergeSource.name)
              setUnmergeSource(null)
              if (selectedRoom) void loadTables(selectedRoom)
            } catch (err) {
              setUnmergeSource(null)
              setNotice(apiErrorMessage(err, t('serve.unmerge_failed')))
            } finally {
              setUnmergeSubmitting(false)
            }
          }}
        />
      )}

      <TablePickerDialog
        open={Boolean(transferSource)}
        onOpenChange={(open) => {
          if (!open) {
            setTransferSource(null)
            setTransferInvoiceName(null)
            setTransferDestinations([])
          }
        }}
        sourceName={transferSource?.name || ''}
        options={transferDestinations.map((row) => ({
          name: row.name,
          room: row.restaurant_room,
        }))}
        loading={transferLoading}
        onConfirm={async (newTable) => {
          if (!transferSource || !transferInvoiceName) return
          try {
            await tableTransfer(transferSource.name, newTable, transferInvoiceName)
            showToast.success(t('serve.table_moved', { table: newTable }))
            setTransferSource(null)
            setTransferInvoiceName(null)
            setTransferDestinations([])
            refreshSelectedRoom()
          } catch (e) {
            if (isUnanswered(e)) {
              // The dialog closes, so it is not tried again blindly.
              setNotice(t('serve.table_move_unclear', { from: transferSource.name, to: newTable }))
              refreshSelectedRoom()
              return
            }
            // The dialog stays open and shows this.
            throw new Error(apiErrorMessage(e, t('serve.table_move_failed')))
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
        open={Boolean(captainTransferSource)}
        onOpenChange={(open) => {
          if (!open) {
            setCaptainTransferSource(null)
            setCaptainSearch('')
            setCaptainOptions([])
          }
        }}
        options={captainOptions}
        loading={captainLoading}
        search={captainSearch}
        onSearchChange={setCaptainSearch}
        sourceValue={
          captainTransferSource
            ? ownerNames.get(captainTransferSource.currentCaptain) ??
              captainTransferSource.currentCaptain
            : undefined
        }
        onConfirm={async (newCaptain) => {
          if (!captainTransferSource) return
          try {
            await captainTransfer(
              captainTransferSource.currentCaptain,
              newCaptain,
              captainTransferSource.invoiceName
            )
            showToast.success(t('serve.captain_moved'))
            setCaptainTransferSource(null)
            setCaptainSearch('')
            setCaptainOptions([])
            refreshSelectedRoom()
          } catch (e) {
            if (isUnanswered(e)) {
              setNotice(t('serve.captain_move_unclear', { order: draftLabel(captainTransferSource.table.name) }))
              refreshSelectedRoom()
              return
            }
            throw new Error(apiErrorMessage(e, t('serve.captain_move_failed')))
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
          currentLabel: t('serve.current_captain'),
          errorFallback: t('serve.captain_move_failed'),
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDestination)}
        onOpenChange={(open) => !open && setPendingDestination(null)}
        title={t('serve.draft_title')}
        description={t('serve.draft_help', {
          from: draftLabel(unsentDestination ?? draftTable),
          to: draftLabel(pendingDestination),
        })}
        confirmVariant="danger"
        confirmLabel={t('serve.draft_confirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          discardDraft()
          const next = pendingDestination
          setPendingDestination(null)
          if (next) navigateToDestination(next)
        }}
      />

      <ConfirmDialog
        open={Boolean(updateFirst)}
        onOpenChange={(open) => !open && setUpdateFirst(null)}
        title={t('serve.unsent_title', { order: draftLabel(updateFirst?.table ?? null) })}
        description={updateFirst ? t(`serve.${updateFirst.action}_update_first`) : ''}
        confirmLabel={t('serve.open_unclear', { order: draftLabel(updateFirst?.table ?? null) })}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          if (updateFirst) navigateToDestination(updateFirst.table)
        }}
      />

      <DiscardDialog open={discardOpen} onOpenChange={setDiscardOpen} order={draftLabel(unsentDestination)} />

      <ConfirmDialog
        open={logoutConfirmOpen}
        onOpenChange={(open) => !isLoggingOut && setLogoutConfirmOpen(open)}
        title={t('serve.logout')}
        description={
          unsentDestination
            ? `${t('serve.logout_unsent', { order: draftLabel(unsentDestination) })} ${t('serve.logout_help')}`
            : t('serve.logout_help')
        }
        confirmLabel={t('serve.logout')}
        cancelLabel={t('common.cancel')}
        loadingLabel={t('ops.loading')}
        isSubmitting={isLoggingOut}
        onConfirm={async () => {
          setIsLoggingOut(true)
          try {
            // Nobody else may see or send these dishes under their own name.
            discardDraft()
            await logoutUser()
            setLogoutConfirmOpen(false)
          } finally {
            setIsLoggingOut(false)
          }
        }}
      />
    </div>
  )
}

function draftLabel(destination: string | null | undefined): string {
  if (!destination) return t('serve.another_order')
  if (destination === 'takeaway') return t('serve.takeaway')
  if (destination === 'delivery') return t('serve.delivery')
  return t('serve.table', { table: destination })
}
