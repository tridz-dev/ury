import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Layout, Square, Armchair } from 'lucide-react';
import { usePOSStore } from '../store/pos-store';
import { useOpenOrderTap } from '../lib/register-turn';
import { useRootStore } from '../store/root-store';
import {
  getRooms,
  getTables,
  getVacantTablesForBranch,
  mergeTablesBatch,
  unmergeTables,
  checkTableReservation,
  createTableReservation,
  getActiveReservations,
  getBranchReservationSettings,
  type Room,
  type Table,
  type TableReservation,
  type BranchReservationSettings,
} from '../lib/table-api';
import { getMergeGroupMembers, formatMergedTableLabelFromGroup, getTableRenderGroups, sortTablesByMergeGroups, isReservationLockWindowActive, filterOperationalTables } from '../lib/table-utils';
import { Spinner, cn, raisedSelectedClass } from '@ury/ui';
import { useTillAlerts } from '../store/till-alerts';
import SectionTitle from '../components/common/SectionTitle';
import { Button } from '@ury/ui';
import { DINE_IN } from '../data/order-types';
import { captainTransfer, getTableOrder, tableTransfer } from '../lib/order-api';
import { printOrder } from '../lib/print';
import { getPOSInvoices, payableTotal, resolvePrintFormat, type POSInvoice } from '../lib/invoice-api';
import { applyTableOccupancyUpdate, canCaptainTransfer, canTableTransfer, derivePOSCapabilities, isUserRestrictedFromTableOrders, shouldMaskAmounts, subscribeTableOccupancy, type TableOccupancyUpdate } from '@ury/core';
import { showToast } from '@ury/ui';
import { t } from '../i18n';
import { resolveAttentionThreshold, useAttentionClock } from '../lib/table-attention';
import LayoutView from '../components/LayoutView';
import TableMergeDialog from '../components/TableMergeDialog';
import TableUnmergeDialog from '../components/TableUnmergeDialog';
import TableTransferDialog from '../components/TableTransferDialog';
import CaptainTransferDialog from '../components/CaptainTransferDialog';
import TableCard, { formatClockTime, type TableBill } from '../components/TableCard';
import ErrorState from '../components/common/ErrorState';
import TableReservationDialog, { type ReservationFormData } from '../components/TableReservationDialog';

// The order lists are paged; this many open table bills is far above what one floor holds.
const OPEN_BILLS_LIMIT = 100;
const OPEN_BILLS_REFRESH_MS = 30_000;

interface OpenBills {
  byTable: Map<string, TableBill[]>;
  /** Read after the latest table change and not cut short, so a table with no entry has no bill. */
  complete: boolean;
}

function groupBillsByTable(invoices: POSInvoice[]): Map<string, TableBill[]> {
  const byTable = new Map<string, TableBill[]>();
  for (const invoice of invoices) {
    if (!invoice.restaurant_table) continue;
    const bill: TableBill = {
      name: invoice.name,
      amount:
        payableTotal(invoice) +
        (invoice.custom_merged_pos_invoice ? Math.round(invoice.custom_merged_total ?? 0) : 0),
      printed: Number(invoice.invoice_printed) === 1,
      paidOnline: Number((invoice as { paid_online?: number }).paid_online) || 0,
    };
    const covered = [invoice.restaurant_table, ...(invoice.custom_merged_tables ?? '').split(',')];
    for (const table of new Set(covered.map((name) => name.trim()).filter(Boolean))) {
      byTable.set(table, [...(byTable.get(table) ?? []), bill]);
    }
  }
  return byTable;
}

const TableView = () => {
  const navigate = useNavigate();
  const { posProfile, setSelectedTable, setSelectedOrderType } = usePOSStore();
  const startTap = useOpenOrderTap();
  const user = useRootStore((state) => state.user);
  const showCaptainTransfer = canCaptainTransfer(user, posProfile);
  const hasTableTransferRole = canTableTransfer(user, posProfile);

  const branch = posProfile?.branch ?? null;
  const canOpenTables = !isUserRestrictedFromTableOrders(user, posProfile);
  const hideAmounts = shouldMaskAmounts(user, posProfile);
  // The server's rule, as on the orders screen: a billing role of the profile (a profile that names none limits
  // nobody), or Administrator or System Manager.
  const canSettle = Boolean(
    posProfile &&
      (!posProfile.role_allowed_for_billing?.length ||
        user?.name === 'Administrator' ||
        user?.roles?.includes('System Manager') ||
        derivePOSCapabilities(user, posProfile).canSettlePayment),
  );

  // Attention badge (legacy urypos parity): the threshold comes from the
  // cached POS Profile (`tableAttention`, positive minutes only — zero or
  // missing disables the badge); the clock re-ticks at least every 30 s and
  // immediately on visibility resume so badges light up and clear on their
  // own. The offset fetch and the timer live here, once for the whole grid —
  // individual cards stay timer-free.
  const attentionThresholdMinutes = resolveAttentionThreshold(posProfile?.tableAttention);
  const attentionClock = useAttentionClock();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [selectedRoom, setSelectedRoom] = useState<string | null>(null);
  const [tables, setTables] = useState<Table[]>([]);
  const [tablesCache, setTablesCache] = useState<Record<string, Table[]>>({});
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [loadingTables, setLoadingTables] = useState(false);

  const [roomsError, setRoomsError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openBills, setOpenBills] = useState<OpenBills | null>(null);
  const [printingTable, setPrintingTable] = useState<string | null>(null);
  const [menuOpenForTable, setMenuOpenForTable] = useState<string | null>(null);
  const [mergeSourceTable, setMergeSourceTable] = useState<Table | null>(null);
  const [unmergeSourceTable, setUnmergeSourceTable] = useState<Table | null>(null);
  const [transferSourceTable, setTransferSourceTable] = useState<Table | null>(null);
  const [transferInvoiceName, setTransferInvoiceName] = useState<string | null>(null);
  const [transferDestinationTables, setTransferDestinationTables] = useState<Table[]>([]);
  const [transferDestinationsLoading, setTransferDestinationsLoading] = useState(false);
  const [captainTransferContext, setCaptainTransferContext] = useState<{
    table: Table;
    invoiceName: string;
    currentCaptain: string;
  } | null>(null);

  // Reservation state
  const [branchSettings, setBranchSettings] = useState<BranchReservationSettings | null>(null);
  const [activeReservationsList, setActiveReservationsList] = useState<TableReservation[]>([]);
  const [reservationTable, setReservationTable] = useState<Table | null>(null);
  // Why the last tapped table did not open, shown on its card.
  const [refusal, setRefusal] = useState<{ table: string; message: string } | null>(null);

  // Load branch reservation settings
  useEffect(() => {
    setBranchSettings(null);
    if (!branch) return;
    let isMounted = true;
    getBranchReservationSettings(branch)
      .then((settings) => {
        if (isMounted) setBranchSettings(settings);
      })
      .catch((err) => {
        console.error('Failed to load branch reservation settings', err);
        if (isMounted) setBranchSettings(null);
      });
    return () => {
      isMounted = false;
    };
  }, [branch]);

  const isReservationEnabled = Boolean(branchSettings && Number(branchSettings.enable_reservation) === 1);

  // Periodic polling for active reservations so buffer windows and status transitions reflect in real time
  useEffect(() => {
    if (!branch) return;
    let isMounted = true;

    const fetchReservations = async () => {
      if (!isMounted) return;
      try {
        const res = await getActiveReservations(branch);
        if (isMounted && res) {
          setActiveReservationsList(res);
        }
      } catch (_e) {
        // Polling failure ignored
      }
    };

    fetchReservations();
    const intervalId = setInterval(fetchReservations, 15000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
    };
  }, [branch]);

  // Derived reservation maps
  const { lockActiveReservationsByTable, upcomingReservationsByTable } = useMemo(() => {
    const lockMap = new Map<string, TableReservation>();
    const upcomingMap = new Map<string, TableReservation>();

    for (const res of activeReservationsList) {
      const isLockActive =
        isReservationLockWindowActive(res, branchSettings?.buffer_time) ||
        (res.is_lock_window_active && res.status === 'Confirmed');
      if (isLockActive && res.status === 'Confirmed') {
        lockMap.set(res.reserved_table, res);
      } else {
        if (!upcomingMap.has(res.reserved_table)) {
          upcomingMap.set(res.reserved_table, res);
        }
      }
    }

    return {
      lockActiveReservationsByTable: lockMap,
      upcomingReservationsByTable: upcomingMap,
    };
  }, [activeReservationsList, branchSettings?.buffer_time]);

  // Amounts and printed bills come from the same lists the orders screen reads. Without them the cards still work:
  // Pay looks the bill up when tapped.
  const loadOpenBills = useCallback(async () => {
    if (!branch) return;
    try {
      const lists = await Promise.all(
        (['Unbilled', 'Draft'] as const).map((status) =>
          getPOSInvoices({ status, limit: OPEN_BILLS_LIMIT, limit_start: 0 })
        )
      );
      setOpenBills({
        byTable: groupBillsByTable(lists.flatMap((list) => list.invoices)),
        complete: lists.every((list) => !list.hasMore),
      });
    } catch (e) {
      console.error(e);
      setOpenBills(null);
    }
  }, [branch]);

  /** A table changed, so "no bill" is unknown until the lists are read again. */
  const refreshOpenBills = useCallback(() => {
    setOpenBills((previous) => previous && { ...previous, complete: false });
    void loadOpenBills();
  }, [loadOpenBills]);

  useEffect(() => {
    void loadOpenBills();
    // A printed bill can be paid elsewhere without its table changing.
    const intervalId = window.setInterval(() => void loadOpenBills(), OPEN_BILLS_REFRESH_MS);
    return () => window.clearInterval(intervalId);
  }, [loadOpenBills]);

  const fetchRooms = useCallback(async () => {
    if (!branch) return;
    setLoadingRooms(true);
    setRoomsError(false);

    try {
      const sessionKey = `ury_rooms_${branch}`;
      const fetchedRooms = await getRooms(branch);
      setRooms(fetchedRooms);
      setSelectedRoom((prev) =>
        prev && fetchedRooms.some((room) => room.name === prev)
          ? prev
          : (fetchedRooms[0]?.name ?? null)
      );
      sessionStorage.setItem(sessionKey, JSON.stringify(fetchedRooms));
    } catch (e) {
      console.error(e);
      setRoomsError(true);
    } finally {
      setLoadingRooms(false);
    }
  }, [branch]);

  useEffect(() => {
    void fetchRooms();
  }, [fetchRooms]);

  const loadTables = useCallback(
    async (roomName: string, options?: { useCache?: boolean }) => {
      if (!roomName) return;
      setError(null);

      const shouldUseCache = options?.useCache !== false;
      if (shouldUseCache && tablesCache[roomName]) {
        setTables(sortTablesByMergeGroups(tablesCache[roomName]));
        setLoadingTables(false);
        return;
      }

      setLoadingTables(true);
      refreshOpenBills();
      try {
        const fetchedTables = await getTables(roomName);
        // Disabled free tables never render on the operational floor grid;
        // disabled occupied tables stay so their open orders can be settled.
        const visibleTables = filterOperationalTables(fetchedTables);
        const sortedTables = sortTablesByMergeGroups(visibleTables);
        setTables(sortedTables);
        setTablesCache((prev) => ({ ...prev, [roomName]: sortedTables }));
      } catch (e) {
        console.error(e);
        setError(t('tables.failed_to_load_tables'));
        setTables([]);
      } finally {
        setLoadingTables(false);
      }
    },
    [tablesCache, refreshOpenBills]
  );

  useEffect(() => {
    if (!selectedRoom) return;
    loadTables(selectedRoom);
  }, [selectedRoom, loadTables]);

  const tablesRef = useRef<Table[]>([]);
  const loadTablesRef = useRef(loadTables);

  useEffect(() => {
    tablesRef.current = tables;
  }, [tables]);

  useEffect(() => {
    loadTablesRef.current = loadTables;
  }, [loadTables]);

  useEffect(() => {
    if (!selectedRoom) return;

    const handleOccupancyUpdate = (payload: TableOccupancyUpdate) => {
      refreshOpenBills();

      if (payload.restaurant_room === selectedRoom) {
        const result = applyTableOccupancyUpdate(tablesRef.current, payload);
        if (!result.found) {
          void loadTablesRef.current(selectedRoom, { useCache: false });
        } else if (result.changed) {
          const nextTables = sortTablesByMergeGroups(filterOperationalTables(result.tables));
          tablesRef.current = nextTables;
          setTables(nextTables);
        }
      }

      setTablesCache((previous) => {
        const cached = previous[payload.restaurant_room];
        if (!cached) return previous;
        const result = applyTableOccupancyUpdate(cached, payload);
        if (!result.found) {
          const nextCache = { ...previous };
          delete nextCache[payload.restaurant_room];
          return nextCache;
        }
        if (!result.changed) return previous;
        return {
          ...previous,
          [payload.restaurant_room]: sortTablesByMergeGroups(filterOperationalTables(result.tables)),
        };
      });
    };

    const reconcile = () => {
      void loadTablesRef.current(selectedRoom, { useCache: false });
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') reconcile();
    };
    const unsubscribe = subscribeTableOccupancy(handleOccupancyUpdate, reconcile);
    window.addEventListener('online', reconcile);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      unsubscribe();
      window.removeEventListener('online', reconcile);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [selectedRoom, refreshOpenBills]);

  const handleNavigateToPOS = async (tableName: string) => {
    if (!selectedRoom) return;
    const goOn = startTap();
    setRefusal(null);
    const refuseReserved = (reservedAt: string) =>
      setRefusal({
        table: tableName,
        message: t('tables.reserved_choose_another', { table: tableName, time: formatClockTime(reservedAt) }),
      });

    // Check if user is restricted from taking table orders
    if (isUserRestrictedFromTableOrders(user, posProfile)) {
      showToast.error(t('errors.dine_in_restricted') || 'Dine In is not available for your role');
      return;
    }

    // Check if table has an ongoing active order first
    try {
      const orderResponse = await getTableOrder(tableName);
      if (!goOn()) return;
      const existingInvoice = orderResponse?.message;
      if (
        existingInvoice &&
        existingInvoice.name &&
        existingInvoice.docstatus === 0 &&
        existingInvoice.invoice_printed !== 1
      ) {
        // Ongoing order exists - allow opening/continuing without reservation lock check
        setSelectedOrderType(DINE_IN);
        setSelectedTable(tableName, selectedRoom);
        navigate('/register');
        return;
      }
    } catch {
      // Continue to check reservation if order fetch failed
    }

    // Check if table is under active reservation lock window
    const activeLockRes = lockActiveReservationsByTable.get(tableName);
    const isActiveLockRes =
      activeLockRes &&
      (activeLockRes.is_lock_window_active ||
        isReservationLockWindowActive(activeLockRes, branchSettings?.buffer_time)) &&
      activeLockRes.status === 'Confirmed';

    if (isActiveLockRes) {
      refuseReserved(activeLockRes.reserved_at);
      return;
    }

    try {
      const reservation = await checkTableReservation(tableName);
      if (!goOn()) return;
      const isResLocked =
        reservation &&
        (reservation.is_lock_window_active ||
          isReservationLockWindowActive(reservation, branchSettings?.buffer_time)) &&
        reservation.status === 'Confirmed';

      if (isResLocked) {
        refuseReserved(reservation.reserved_at);
        return;
      }

      setSelectedOrderType(DINE_IN);
      setSelectedTable(tableName, selectedRoom);
      navigate('/register');
    } catch {
      if (!goOn()) return;
      setSelectedOrderType(DINE_IN);
      setSelectedTable(tableName, selectedRoom);
      navigate('/register');
    }
  };

  const handleReserveConfirm = async (data: ReservationFormData) => {
    if (!reservationTable) return;
    try {
      await createTableReservation({
        table: reservationTable.name,
        customer: data.customer,
        customer_name: data.customer_name,
        customer_phone: data.customer_phone,
        no_of_pax: data.no_of_pax,
        reserved_at: data.reservedAt,
        notes: data.notes,
        branch: branch || undefined,
      });
      showToast.success(t('reservations.reserve_success'));
      if (selectedRoom) {
        await loadTables(selectedRoom, { useCache: false });
      }
      setReservationTable(null);
    } catch (error) {
      showToast.error(error instanceof Error ? error.message : t('reservations.reserve_failed'));
      throw error;
    }
  };

  const handlePayTable = async (table: Table, bill?: TableBill) => {
    let invoice = bill?.name;
    if (!invoice) {
      try {
        invoice = (await getTableOrder(table.name))?.message?.name;
      } catch (e) {
        showToast.error(e instanceof Error ? e.message : t('tables.no_active_order'));
        return;
      }
    }
    if (!invoice) {
      showToast.error(t('tables.no_active_order'));
      refreshOpenBills();
      return;
    }
    navigate(`/orders/${encodeURIComponent(invoice)}/pay`, { state: { from: '/tables' } });
  };

  const handlePrintTable = async (table: Table) => {
    if (!posProfile) {
      showToast.error(t('tables.pos_profile_not_loaded'));
      return;
    }

    setPrintingTable(table.name);
    try {
      const orderResponse = await getTableOrder(table.name);
      const invoiceId = orderResponse.message?.name;

      if (!invoiceId) {
        showToast.error(t('tables.no_active_order'));
        return;
      }

      await printOrder({
        orderId: invoiceId,
        posProfile,
        printFormat: resolvePrintFormat(
          orderResponse.message ?? {},
          posProfile.print_format
        ),
      });
      showToast.success(t('tables.printed_successfully'));
      await loadTables(table.restaurant_room, { useCache: false });
    } catch (error) {
      const failed = t('errors.print_failed', { reason: error instanceof Error ? error.message : String(error) });
      showToast.error(failed);
      useTillAlerts.getState().add(`${table.name}: ${failed}`);
    } finally {
      setPrintingTable(null);
    }
  };

  const handleMergeConfirm = async (targetNames: string[]) => {
    if (!mergeSourceTable || targetNames.length === 0) return;

    const sourceName = mergeSourceTable.name;

    try {
      await mergeTablesBatch(sourceName, targetNames);
      if (selectedRoom) {
        await loadTables(selectedRoom, { useCache: false });
      }
      showToast.success(t('tables.merge_success'));
    } catch (error) {
      showToast.error(error instanceof Error ? error.message : t('tables.merge_failed'));
      throw error;
    }
  };

  const handleUnmergeConfirm = async () => {
    if (!unmergeSourceTable) return;

    try {
      await unmergeTables(unmergeSourceTable.name);
      if (selectedRoom) {
        await loadTables(selectedRoom, { useCache: false });
      }
      showToast.success(t('tables.unmerge_success'));
    } catch (error) {
      showToast.error(error instanceof Error ? error.message : t('tables.unmerge_failed'));
      throw error;
    }
  };

  const validateActiveTableOrder = async (tableName: string) => {
    const orderResponse = await getTableOrder(tableName);
    const invoice = orderResponse.message;

    if (!invoice?.name) {
      throw new Error(t('tables.no_active_order'));
    }
    if (invoice.invoice_printed === 1) {
      throw new Error(t('tables.order_already_billed'));
    }

    return invoice;
  };

  const handleOpenTransferTable = async (table: Table) => {
    if (getMergeGroupMembers(table, tables).length > 1) {
      showToast.error(t('tables.transfer_not_for_merged'));
      return;
    }

    if (!branch) {
      showToast.error(t('tables.transfer_failed'));
      return;
    }

    setTransferSourceTable(table);
    setTransferInvoiceName(null);
    setTransferDestinationTables([]);
    setTransferDestinationsLoading(true);

    try {
      const invoice = await validateActiveTableOrder(table.name);
      const destinations = await getVacantTablesForBranch(branch, table.name);
      setTransferDestinationTables(destinations);
      setTransferInvoiceName(invoice.name);
    } catch (error) {
      setTransferSourceTable(null);
      setTransferInvoiceName(null);
      setTransferDestinationTables([]);
      showToast.error(error instanceof Error ? error.message : t('tables.transfer_failed'));
    } finally {
      setTransferDestinationsLoading(false);
    }
  };

  const handleOpenCaptainTransfer = async (table: Table) => {
    try {
      const invoice = await validateActiveTableOrder(table.name);
      if (!invoice.waiter) {
        throw new Error(t('tables.no_active_order'));
      }
      setCaptainTransferContext({
        table,
        invoiceName: invoice.name,
        currentCaptain: invoice.waiter,
      });
    } catch (error) {
      showToast.error(error instanceof Error ? error.message : t('tables.transfer_failed'));
    }
  };

  const handleTableTransferConfirm = async (newTable: string) => {
    if (!transferSourceTable || !transferInvoiceName) return;

    try {
      await tableTransfer(transferSourceTable.name, newTable, transferInvoiceName);
      if (selectedRoom) {
        await loadTables(selectedRoom, { useCache: false });
      }
      showToast.success(t('tables.transfer_success'));
    } catch (error) {
      showToast.error(error instanceof Error ? error.message : t('tables.transfer_failed'));
      throw error;
    }
  };

  const handleCaptainTransferConfirm = async (newCaptain: string) => {
    if (!captainTransferContext) return;

    const { currentCaptain, invoiceName } = captainTransferContext;

    try {
      await captainTransfer(currentCaptain, newCaptain, invoiceName);
      if (selectedRoom) {
        await loadTables(selectedRoom, { useCache: false });
      }
      showToast.success(t('tables.captain_transfer_success'));
    } catch (error) {
      showToast.error(error instanceof Error ? error.message : t('tables.transfer_failed'));
      throw error;
    }
  };

  const mergeAvailableTables = useMemo(() => {
    if (!mergeSourceTable) return [];
    const sourceCluster = new Set(getMergeGroupMembers(mergeSourceTable, tables));
    return tables.filter((table) => {
      if (table.name === mergeSourceTable.name) return false;
      if (sourceCluster.has(table.name)) return false;
      if (table.occupied === 1 && mergeSourceTable.occupied === 1) return false;
      return true;
    });
  }, [mergeSourceTable, tables]);

  const tablesToDisplay = useMemo(() => sortTablesByMergeGroups(tables), [tables]);

  const unmergeGroupMembers = useMemo(() => {
    if (!unmergeSourceTable) return [];
    return getMergeGroupMembers(unmergeSourceTable, tablesToDisplay);
  }, [unmergeSourceTable, tablesToDisplay]);

  const tableRenderGroups = useMemo(() => getTableRenderGroups(tablesToDisplay), [tablesToDisplay]);

  /** What a card shows. A merged group is one card, acting on the table that holds the order. */
  const describeGroup = (group: Table[]) => {
    const names = group.map((table) => table.name);
    const held = group.find((table) => table.occupied === 1) ?? group[0];
    const seats = group.every((table) => typeof table.no_of_seats === 'number')
      ? group.reduce((sum, table) => sum + table.no_of_seats!, 0)
      : held.no_of_seats;
    const lockedName = names.find((name) => lockActiveReservationsByTable.has(name));
    // A merged group's bill is held by any one of its tables.
    const bills = [
      ...new Map(
        names.flatMap((name) => openBills?.byTable.get(name) ?? []).map((bill) => [bill.name, bill])
      ).values(),
    ];
    return {
      table: group.length > 1 ? { ...held, no_of_seats: seats } : held,
      label: group.length > 1 ? formatMergedTableLabelFromGroup(names) : undefined,
      names,
      bills,
      reservation: lockedName ? lockActiveReservationsByTable.get(lockedName)! : null,
      busy: held.occupied === 1 || Boolean(lockedName) || bills.some((bill) => bill.printed),
    };
  };

  const renderTableCard = ({ table, label, names, bills, reservation }: ReturnType<typeof describeGroup>) => {
    const canTransferTable = hasTableTransferRole && table.occupied === 1 && names.length <= 1;

    return (
      <TableCard
        key={names.join('-')}
        table={table}
        isReserved={Boolean(reservation)}
        upcomingReservation={upcomingReservationsByTable.get(table.name) || null}
        activeReservation={reservation}
        reservationEnabled={isReservationEnabled}
        mergeGroupLabel={label}
        notice={refusal && names.includes(refusal.table) ? refusal.message : undefined}
        className={names.length > 1 ? 'col-span-2' : undefined}
        menuOpen={menuOpenForTable === table.name}
        onMenuOpenChange={(open) => setMenuOpenForTable(open ? table.name : null)}
        onMerge={() => setMergeSourceTable(table)}
        onUnmerge={() => setUnmergeSourceTable(table)}
        onTransferTable={canTransferTable ? () => void handleOpenTransferTable(table) : undefined}
        onTransferCaptain={() => void handleOpenCaptainTransfer(table)}
        showCaptainTransfer={showCaptainTransfer}
        onReserve={isReservationEnabled ? () => setReservationTable(table) : undefined}
        onNavigate={() => handleNavigateToPOS(table.name)}
        canOpen={canOpenTables}
        bills={bills}
        noOrder={table.occupied === 1 && Boolean(openBills?.complete) && bills.length === 0}
        onPay={canSettle ? (bill) => void handlePayTable(table, bill) : undefined}
        hideAmounts={hideAmounts}
        onPrint={() => void handlePrintTable(table)}
        isPrinting={printingTable === table.name}
        attentionThresholdMinutes={attentionThresholdMinutes}
        serverTimeOffsetMs={attentionClock.serverTimeOffsetMs}
        nowMs={attentionClock.nowMs}
      />
    );
  };

  const hasRooms = rooms.length > 0;
  const showGridSkeleton = loadingTables || !selectedRoom;

  const handleRoomChange = (roomName: string) => {
    setRefusal(null);
    if (roomName === selectedRoom) {
      loadTables(roomName, { useCache: false });
      return;
    }

    setSelectedRoom(roomName);

    if (tablesCache[roomName]) {
      setTables(sortTablesByMergeGroups(tablesCache[roomName]));
      setLoadingTables(false);
    } else {
      setLoadingTables(true);
      setTables([]);
    }
  };

  const [isLayoutView, setIsLayoutView] = useState(false);

  const handleLayoutView = () => {
    if (selectedRoom) {
      loadTables(selectedRoom, { useCache: false });
    }
    setIsLayoutView(true);
  };

  if (isLayoutView && selectedRoom) {
    // The plan says what the grid says: a held table, and every table merged with it, is not free.
    const reservedAtByTable = new Map(
      tableRenderGroups.map(describeGroup).flatMap(({ names, reservation }) =>
        reservation ? names.map((name) => [name, reservation.reserved_at] as const) : []
      )
    );
    return (
      <LayoutView
        selectedRoom={selectedRoom}
        tables={tablesToDisplay}
        reservedAtByTable={reservedAtByTable}
        onBackToGrid={() => setIsLayoutView(false)}
        onRefresh={() => loadTables(selectedRoom, { useCache: false })}
      />
    );
  }

  const cards = tableRenderGroups.map(describeGroup);
  // Tables in use come first; free ones are short and keep their own group.
  const busyCards = cards.filter((card) => card.busy);
  const freeCards = cards.filter((card) => !card.busy);
  const gridClass = 'grid grid-cols-2 items-start gap-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5';

  return (
    <div className="flex flex-col h-full">
      <div className="border-b border-hair2 bg-card px-4 py-2 shadow-sm">
        <div className="mx-auto flex max-w-screen-xl items-start justify-between gap-4">
          <div className={cn('flex min-w-0 flex-wrap gap-1 rounded-lg', hasRooms && 'bg-muted p-0.5')}>
            {rooms.map((room) => (
              <Button
                key={room.name}
                variant="ghost"
                size="touch"
                data-selected={selectedRoom === room.name}
                aria-pressed={selectedRoom === room.name}
                onClick={() => handleRoomChange(room.name)}
                className={selectedRoom === room.name ? cn(raisedSelectedClass, 'font-semibold hover:bg-card hover:text-primary') : 'text-muted-foreground'}
              >
                <span dir="auto">{room.name}</span>
              </Button>
            ))}
          </div>

          <Button
            variant="outline"
            size="touch"
            className="shrink-0 gap-2 border-hair2 bg-card"
            onClick={() => handleLayoutView()}
            disabled={!selectedRoom}
          >
            <Layout aria-hidden="true" className="h-4 w-4" />
            {t('tables.layout_view')}
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-auto bg-muted p-3">
        <div className="mx-auto h-full max-w-screen-xl">
          {roomsError ? (
            <ErrorState
              className="[&>div]:border-0"
              title={t('tables.failed_to_load_rooms')}
              onRetry={() => void fetchRooms()}
            />
          ) : loadingRooms ? (
            <Spinner message={t('common.loading_rooms')} />
          ) : !hasRooms ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
              <Square aria-hidden="true" className="h-10 w-10" />
              <p>{t('tables.no_rooms_for_branch')}</p>
            </div>
          ) : error && !loadingTables ? (
            <ErrorState
              className="[&>div]:border-0"
              title={error}
              onRetry={() => selectedRoom && void loadTables(selectedRoom, { useCache: false })}
            />
          ) : showGridSkeleton ? (
            <Spinner message={t('common.loading_tables')} />
          ) : tablesToDisplay.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
              <Square aria-hidden="true" className="h-10 w-10" />
              <p>{t('tables.no_tables_found')}</p>
            </div>
          ) : (
            <div className="flex flex-col gap-4 pb-3">
              {busyCards.length > 0 && <div className={gridClass}>{busyCards.map(renderTableCard)}</div>}
              {freeCards.length > 0 && (
                <section aria-label={t('tables.available')} className="flex flex-col gap-2">
                  <SectionTitle icon={Armchair} className="border-b border-hair2">{t('tables.available')}</SectionTitle>
                  <div className={gridClass}>{freeCards.map(renderTableCard)}</div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      <TableMergeDialog
        open={mergeSourceTable !== null}
        onOpenChange={(open) => {
          if (!open) setMergeSourceTable(null);
        }}
        sourceTable={mergeSourceTable}
        availableTables={mergeAvailableTables}
        onConfirm={handleMergeConfirm}
      />

      <TableUnmergeDialog
        open={unmergeSourceTable !== null}
        onOpenChange={(open) => {
          if (!open) setUnmergeSourceTable(null);
        }}
        sourceTable={unmergeSourceTable}
        groupMembers={unmergeGroupMembers}
        onConfirm={handleUnmergeConfirm}
      />

      <TableTransferDialog
        open={transferSourceTable !== null}
        onOpenChange={(open) => {
          if (!open) {
            setTransferSourceTable(null);
            setTransferInvoiceName(null);
            setTransferDestinationTables([]);
          }
        }}
        sourceTable={transferSourceTable}
        destinationTables={transferDestinationTables}
        loading={transferDestinationsLoading}
        onConfirm={handleTableTransferConfirm}
      />

      <CaptainTransferDialog
        open={captainTransferContext !== null}
        onOpenChange={(open) => {
          if (!open) setCaptainTransferContext(null);
        }}
        currentCaptain={captainTransferContext?.currentCaptain ?? ''}
        onConfirm={handleCaptainTransferConfirm}
      />

      <TableReservationDialog
        open={reservationTable !== null}
        table={reservationTable}
        onOpenChange={(open) => {
          if (!open) setReservationTable(null);
        }}
        onConfirm={handleReserveConfirm}
      />

    </div>
  );
};

export default TableView;
