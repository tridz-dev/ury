import React, { useEffect, useMemo, useState } from 'react';
import { X, Square, AlertTriangle, CalendarClock, Check, CircleDashed, Users } from 'lucide-react';
import { naturalCompare } from '@ury/core';
import { usePOSStore } from '../store/pos-store';
import { Dialog, DialogContent, Button, Badge, Spinner, showToast, cn } from '@ury/ui';
import { getRooms, getTables, getActiveReservations, checkTableReservation, Room, Table, TableReservation } from '../lib/table-api';
import { getTableOrder } from '../lib/order-api';
import { TableShapeIcon } from './TableShapeIcon';
import { formatClockTime } from './TableCard';
import { getMergeGroupMembers, formatMergedTableLabelFromGroup, isReservationLockWindowActive, filterOperationalTables } from '../lib/table-utils';
import ErrorState from './common/ErrorState';
import { t } from '../i18n';

interface Props {
  onClose: () => void;
}

const TableSelectionDialog: React.FC<Props> = ({ onClose }) => {
  const { selectedTable, setSelectedTable, posProfile } = usePOSStore();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [tables, setTables] = useState<Table[]>([]);
  const [activeReservationsList, setActiveReservationsList] = useState<TableReservation[]>([]);
  const [tablesCache, setTablesCache] = useState<Record<string, Table[]>>({});
  const [selectedRoom, setSelectedRoom] = useState<string | null>(null);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [loadingTables, setLoadingTables] = useState(false);
  const [roomsFailed, setRoomsFailed] = useState(false);
  const [tablesFailed, setTablesFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [tableWarning, setTableWarning] = useState<string | null>(null);

  const sortTables = (tables: Table[]): Table[] => {
    return [...tables].sort((a, b) => naturalCompare(a.name, b.name));
  };

  // Fetch active reservations for the branch
  useEffect(() => {
    if (!posProfile?.branch) return;
    getActiveReservations(posProfile.branch)
      .then((res) => setActiveReservationsList(res || []))
      .catch(() => setActiveReservationsList([]));
  }, [posProfile?.branch]);

  const lockActiveReservationsByTable = useMemo(() => {
    const map = new Map<string, TableReservation>();
    for (const res of activeReservationsList) {
      const isLockActive =
        isReservationLockWindowActive(res) ||
        (res.is_lock_window_active && res.status === 'Confirmed');
      if (isLockActive && res.status === 'Confirmed') {
        map.set(res.reserved_table, res);
      }
    }
    return map;
  }, [activeReservationsList]);

  const formatReservedLabel = (reservedAt?: string) => {
    const formatted = reservedAt ? formatClockTime(reservedAt) : '';
    return formatted ? t('tables.reserved_for', { time: formatted }) : t('tables.reserved_badge');
  };

  // Fetch rooms on mount with session storage
  useEffect(() => {
    async function fetchRooms() {
      if (!posProfile?.branch) return;
      setLoadingRooms(true);
      setRoomsFailed(false);

      try {
        const sessionKey = `ury_rooms_${posProfile.branch}`;
        const fetchedRooms = await getRooms(posProfile.branch);
        setRooms(fetchedRooms);
        setSelectedRoom(fetchedRooms[0]?.name ?? null);
        sessionStorage.setItem(sessionKey, JSON.stringify(fetchedRooms));
      } catch {
        setRoomsFailed(true);
      } finally {
        setLoadingRooms(false);
      }
    }
    fetchRooms();
  }, [posProfile?.branch, attempt]);

  // Fetch tables when selectedRoom changes, but cache per room
  useEffect(() => {
    async function fetchTables() {
      if (!selectedRoom) return;
      setTablesFailed(false);
      if (tablesCache[selectedRoom]) {
        setTables(sortTables(filterOperationalTables(tablesCache[selectedRoom])));
        setLoadingTables(false);
        return;
      }
      setLoadingTables(true);
      try {
        const fetchedTables = await getTables(selectedRoom);
        // Never offer a disabled free table for a new order; disabled tables
        // with an active order stay selectable so staff can open them.
        const visibleTables = filterOperationalTables(fetchedTables);
        const sortedTables = sortTables(visibleTables);
        setTables(sortedTables);
        setTablesCache(prev => ({ ...prev, [selectedRoom]: visibleTables }));
      } catch {
        setTablesFailed(true);
        setTables([]);
      } finally {
        setLoadingTables(false);
      }
    }
    fetchTables();
  }, [selectedRoom, attempt]);

  // Clear cache when modal closes
  useEffect(() => {
    if (!selectedRoom) {
      setTablesCache({});
    }
  }, [onClose]);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="bg-card rounded-lg w-full h-5/6 max-w-2xl mx-auto p-0 overflow-y-auto">
        <div className="p-4 border-b border-border flex justify-between items-center">
          <h2 className="text-lg font-semibold text-foreground">{t('common.select_table_title')}</h2>
          <Button onClick={onClose} variant="ghost" size="icon" aria-label={t('common.close')}>
            <X className="w-5 h-5" />
          </Button>
        </div>
        <div className="p-4">
          {/* Reservation Buffer Warning Banner */}
          {tableWarning && (
            <div
              role="alert"
              className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-warning-tint-border bg-warning-tint p-3 text-foreground animate-in fade-in"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0 text-warning" />
                <span className="text-sm font-semibold">{tableWarning}</span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('common.dismiss')}
                onClick={() => setTableWarning(null)}
                className="shrink-0"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          )}

          {/* Room Selection */}
          {loadingRooms ? (
            <div className="mb-6">
              <Spinner message={t('common.loading_rooms')} />
            </div>
          ) : roomsFailed ? (
            <ErrorState title={t('tables.failed_to_load_rooms')} onRetry={() => setAttempt((n) => n + 1)} />
          ) : rooms.length === 0 ? (
            <div className="mb-6 flex flex-col items-center justify-center gap-2 text-muted-foreground">
              <Square className="w-8 h-8 mb-1" />
              <span>{t('common.no_rooms_found')}</span>
            </div>
          ) : (
            <div className="flex gap-2 mb-6">
              {rooms.map(room => (
                <Button
                  key={room.name}
                  onClick={() => {
                    setSelectedRoom(room.name);
                    setTableWarning(null);
                  }}
                  variant="tab"
                  data-selected={selectedRoom === room.name}
                  aria-pressed={selectedRoom === room.name}
                  className="h-11 data-[selected=true]:font-semibold data-[selected=true]:underline underline-offset-4"
                >
                  {room.name}
                </Button>
              ))}
            </div>
          )}

          {/* Table Grid */}
          {roomsFailed ? null : loadingTables ? (
            <div className="">
              <Spinner message={t('common.loading_tables')} />
            </div>
          ) : tablesFailed ? (
            <ErrorState title={t('tables.failed_to_load_tables')} onRetry={() => setAttempt((n) => n + 1)} />
          ) : tables.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 text-muted-foreground mt-8">
              <Square className="w-8 h-8 mb-1" />
              <span>{t('common.no_tables_found')}</span>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-6">
              {tables.map(table => {
                const activeRes = lockActiveReservationsByTable.get(table.name);
                const isReserved = !!activeRes;

                return (
                  <Button
                    key={table.name}
                    onClick={async () => {
                      // Check if the table has an ongoing order first
                      try {
                        const orderRes = await getTableOrder(table.name);
                        const existingInvoice = orderRes?.message;
                        if (
                          existingInvoice &&
                          existingInvoice.name &&
                          existingInvoice.docstatus === 0 &&
                          existingInvoice.invoice_printed !== 1
                        ) {
                          setTableWarning(null);
                          setSelectedTable(table.name, selectedRoom);
                          onClose();
                          return;
                        }
                      } catch {}

                      let currentActiveRes = activeRes;
                      if (!currentActiveRes) {
                        try {
                          const res = await checkTableReservation(table.name);
                          if (
                            res &&
                            (res.is_lock_window_active || isReservationLockWindowActive(res)) &&
                            res.status === 'Confirmed'
                          ) {
                            currentActiveRes = res;
                          }
                        } catch {}
                      }

                      if (currentActiveRes) {
                        const timeStr = formatClockTime(currentActiveRes.reserved_at);
                        const warningMsg = t('tables.reserved_choose_another', { table: table.name, time: timeStr });
                        setTableWarning(warningMsg);
                        showToast.error(warningMsg);
                        return;
                      }
                      setTableWarning(null);
                      setSelectedTable(table.name, selectedRoom);
                      onClose();
                    }}
                    variant="outline"
                    aria-pressed={selectedTable === table.name}
                    className={cn(
                      'h-fit min-h-28 p-3 rounded-lg flex flex-col items-center gap-2 whitespace-normal relative',
                      table.occupied === 1
                        ? 'border-2 border-solid border-warning-tint-border bg-warning-tint'
                        : isReserved
                        ? 'border-4 border-double border-primary bg-card'
                        : 'border-2 border-dashed border-border bg-card',
                      selectedTable === table.name && 'ring-2 ring-ring'
                    )}
                  >
                    {selectedTable === table.name && (
                      <Check aria-hidden="true" className="absolute end-2 top-2 h-4 w-4 text-foreground" />
                    )}
                    <TableShapeIcon shape={table.table_shape} className="w-8 h-8 text-muted-foreground" />
                    <div className="text-center">
                      <div dir="auto" className="font-medium">{table.name}</div>
                      {(() => {
                        const members = getMergeGroupMembers(table, tables);
                        const label =
                          members.length > 1 ? formatMergedTableLabelFromGroup(members) : null;
                        return label && label !== table.name ? (
                          <div className="mt-1 truncate text-xs text-muted-foreground">{label}</div>
                        ) : null;
                      })()}
                      <div className="mt-2 flex flex-wrap justify-center gap-1">
                        {table.occupied === 1 ? (
                          <Badge variant="warning" className="gap-1">
                            <Users aria-hidden="true" className="h-3.5 w-3.5" />
                            {t('tables.occupied')}
                          </Badge>
                        ) : isReserved ? (
                          <Badge variant="outline" className="h-auto gap-1 whitespace-normal py-1">
                            <CalendarClock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                            {formatReservedLabel(activeRes?.reserved_at)}
                          </Badge>
                        ) : (
                          <Badge variant="success" className="gap-1">
                            <CircleDashed aria-hidden="true" className="h-3.5 w-3.5" />
                            {t('tables.available')}
                          </Badge>
                        )}
                      </div>
                    </div>
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default TableSelectionDialog;
 