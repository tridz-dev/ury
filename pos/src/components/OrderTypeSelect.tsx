import { useState } from 'react';
import { usePOSStore } from '../store/pos-store';
import { useRootStore } from '../store/root-store';
import { cn } from '@ury/ui';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ury/ui';
import TableSelectionDialog from './TableSelectionDialog';
import { DEFAULT_ORDER_TYPE, DINE_IN, ORDER_TYPES, orderTypeLabel, type OrderType} from '../data/order-types';
import { HandPlatter } from 'lucide-react';
import { isUserRestrictedFromTableOrders } from '@ury/core';
import { formatMergedTableLabel } from '../lib/table-utils';
import { t } from '../i18n';

interface OrderTypeSelectProps {
  disabled?: boolean;
}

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
    <div>
      <div className="grid grid-cols-3 gap-2">
        {ORDER_TYPES.map(({ value, icon: Icon }) => {
          const isDineIn = value === DINE_IN;
          const lockedWhileUpdating = isUpdatingOrder && !canEditExistingOrderType;
          const isDisabled = disabled || (isDineIn && isRestrictedFromTableOrders) || lockedWhileUpdating;

          return (
            <Button
              key={value}
              onClick={() => handleOrderTypeSelect(value)}
              variant="outline"
              aria-pressed={selectedOrderType === value}
              className={cn(
                'h-auto min-h-11 gap-1.5 whitespace-normal px-1.5 py-1 leading-tight',
                selectedOrderType === value && 'border-primary bg-primary-tint text-primary hover:bg-primary-tint',
              )}
              disabled={isDisabled}
              title={isDineIn && isRestrictedFromTableOrders ? t('errors.dine_in_restricted') || 'Dine In is not available for your role' : undefined}
            >
              <Icon className="w-4 h-4" />
              {orderTypeLabel(value)}
            </Button>
          );
        })}
        {/* The chosen table takes the sixth place, so dine-in is no taller than the other types. */}
        {selectedOrderType === DINE_IN && selectedTable && (
          <Button
            onClick={() => setShowTableDialog(true)}
            variant="ghost"
            className="h-auto min-h-11 gap-1.5 whitespace-normal px-1.5 py-1 leading-tight text-primary"
            disabled={disabled}
          >
            <HandPlatter className="w-4 h-4" /> {tableDisplayLabel}
          </Button>
        )}
      </div>

      <Dialog open={pendingType !== null} onOpenChange={(next) => !next && setPendingType(null)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              {t('order_change.title', { type: pendingType ? orderTypeLabel(pendingType) : '' })}
            </DialogTitle>
            <DialogDescription>
              {t(itemCount === 1 ? 'order_change.body_one' : 'order_change.body_other', { count: itemCount })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" className="h-11" onClick={() => setPendingType(null)}>
              {t('order_change.keep')}
            </Button>
            <Button
              className="h-11"
              onClick={() => {
                if (pendingType) switchTo(pendingType);
                setPendingType(null);
              }}
            >
              {t('order_change.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {showTableDialog && (
        <TableSelectionDialog onClose={handleTableDialogClose} />
      )}
    </div>
  );
};

export default OrderTypeSelect; 