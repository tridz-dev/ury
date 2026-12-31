import { useState } from 'react';
import { usePOSStore } from '../store/pos-store';
import { useRootStore } from '../store/root-store';
import { Button, cn, raisedSelectedClass } from '@ury/ui';
import ClearCartDialog from './common/ClearCartDialog';
import TableSelectionDialog from './TableSelectionDialog';
import { DEFAULT_ORDER_TYPE, DINE_IN, ORDER_TYPES, orderTypeLabel, type OrderType} from '../data/order-types';
import { HandPlatter } from 'lucide-react';
import { isUserRestrictedFromTableOrders } from '@ury/core';
import { formatMergedTableLabel } from '../lib/table-utils';
import { t } from '../i18n';

interface OrderTypeSelectProps {
  disabled?: boolean;
}

// Made once: the same element again is not drawn again, and this control redraws with every dish.
const TYPE_ICONS = new Map(ORDER_TYPES.map(({ value, icon: Icon }) => [value, <Icon key={value} className="h-4 w-4" aria-hidden />]));

const OrderTypeSelect = ({ disabled }: OrderTypeSelectProps) => {
  const {
    selectedOrderType,
    setSelectedOrderType,
    changeOrderTypeOnUpdate,
    selectedTable,
    tableOrder,
    posProfile,
    isUpdatingOrder,
    activeOrders,
  } = usePOSStore();
  // Waiting for "yes, clear the cart".
  const [pendingType, setPendingType] = useState<OrderType | null>(null);
  const itemCount = Math.round((activeOrders ?? []).reduce((sum, line) => sum + line.quantity, 0) * 1000) / 1000;
  const { user } = useRootStore();
  const [showTableDialog, setShowTableDialog] = useState(false);

  // Check if user is restricted from table orders
  const isRestrictedFromTableOrders = isUserRestrictedFromTableOrders(user, posProfile);

  const handleOrderTypeSelect = (type: OrderType) => {
    // Prevent selecting "Dine In" if user is restricted
    if (type === DINE_IN && isRestrictedFromTableOrders) {
      return;
    }
    
    if (isUpdatingOrder) {
      changeOrderTypeOnUpdate(type);
      if (type === DINE_IN) {
        setShowTableDialog(true);
      }
      return;
    }

    if (type !== selectedOrderType && itemCount > 0) {
      setPendingType(type);
      return;
    }
    switchTo(type);
  };

  // Starts a new order of this type, which empties the cart.
  const switchTo = (type: OrderType) => {
    setSelectedOrderType(type);
    if (type === DINE_IN) {
      setShowTableDialog(true);
    }
  };

  // Editing an existing invoice locks the type unless the profile enables
  // "Enable Order Type Edit". The server re-prices the order for the new type
  // and releases / assigns the table when moving off / onto Dine In.
  const canEditExistingOrderType = !!posProfile?.edit_order_type;

  const handleTableDialogClose = () => {
    setShowTableDialog(false);
    // Use a timeout to allow state to update before checking
    setTimeout(() => {
      const currentState = usePOSStore.getState();
      if (currentState.selectedOrderType === DINE_IN && !currentState.selectedTable) {
        if (currentState.isUpdatingOrder && currentState.originalOrderType) {
          // No table picked: keep the invoice's original type, stay in edit mode.
          currentState.changeOrderTypeOnUpdate(currentState.originalOrderType);
        } else {
          setSelectedOrderType(DEFAULT_ORDER_TYPE);
        }
      }
    }, 100);
  };

  const tableDisplayLabel =
    selectedTable && tableOrder?.message?.restaurant_table
      ? formatMergedTableLabel(
          tableOrder.message.restaurant_table,
          tableOrder.message.custom_merged_tables
        )
      : selectedTable;

  return (
    <div className="contents">
      {/* One control: every type in one row, each as wide as its name needs, so none wraps or scrolls away. */}
      <div className="col-span-2 flex flex-wrap gap-0.5 rounded-lg bg-muted p-1">
        {ORDER_TYPES.map(({ value }) => {
          const isDineIn = value === DINE_IN;
          const lockedWhileUpdating = isUpdatingOrder && !canEditExistingOrderType;
          const isDisabled = disabled || (isDineIn && isRestrictedFromTableOrders) || lockedWhileUpdating;
          const selected = selectedOrderType === value;

          return (
            <Button
              key={value}
              onClick={() => handleOrderTypeSelect(value)}
              variant="ghost"
              aria-pressed={selected}
              className={cn(
                'min-h-12 flex-auto flex-col gap-0.5 whitespace-normal px-1 text-center text-xs font-semibold leading-tight',
                selected ? cn(raisedSelectedClass, 'hover:bg-card hover:text-primary') : 'text-muted-foreground',
                // The type of a locked order is still the one thing here worth reading.
                selected && lockedWhileUpdating && 'disabled:opacity-100',
              )}
              disabled={isDisabled}
              title={isDineIn && isRestrictedFromTableOrders ? t('errors.dine_in_restricted') || 'Dine In is not available for your role' : undefined}
            >
              {TYPE_ICONS.get(value)}
              {orderTypeLabel(value)}
            </Button>
          );
        })}
      </div>
      {selectedOrderType === DINE_IN && (
        <Button
          onClick={() => setShowTableDialog(true)}
          variant="chrome"
          size="touch"
          className="min-w-0 justify-start gap-2 px-3"
          disabled={disabled}
        >
          <HandPlatter className="h-4 w-4 text-muted-foreground" />
          <span className="truncate">{selectedTable ? tableDisplayLabel : t('common.select_table_title')}</span>
        </Button>
      )}

      <ClearCartDialog
        to={pendingType ? orderTypeLabel(pendingType) : null}
        count={itemCount}
        onKeep={() => setPendingType(null)}
        onConfirm={() => {
          if (pendingType) switchTo(pendingType);
          setPendingType(null);
        }}
      />

      {showTableDialog && (
        <TableSelectionDialog onClose={handleTableDialogClose} />
      )}
    </div>
  );
};

export default OrderTypeSelect;
