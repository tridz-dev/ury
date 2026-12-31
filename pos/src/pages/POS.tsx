import { useCallback, useState } from 'react';
import { t } from '../i18n';
import { useShallow } from 'zustand/react/shallow';
import { Button, Spinner } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import Sidebar from '../components/Sidebar';
import DishTabs from '../components/DishTabs';
import OrderPanel from '../components/OrderPanel';
import ProductDialog from '../components/ProductDialog';
import SavedBillButton from '../components/SavedBillButton';
import { useLoadRegisterDisplay } from '../lib/register-display';
import MenuList from '../components/MenuList';
import ErrorState from '../components/common/ErrorState';
import { usePOSStore, type MenuItem } from '../store/pos-store';
import { orderTypeLabel } from '../data/order-types';
import InitialLoader from '../components/InitialLoader';

/** Under 1024px the cart is a drawer: this bar shows what is in it and opens it. */
function CartBar({ open, onOpen, savedBill }: { open: boolean; onOpen: () => void; savedBill: string | null }) {
  const { activeOrders, selectedOrderType, getItemPrice } = usePOSStore(
    useShallow((s) => ({
      activeOrders: s.activeOrders,
      selectedOrderType: s.selectedOrderType,
      getItemPrice: s.getItemPrice,
    })),
  );
  const lines = activeOrders ?? [];
  const count = Math.round(lines.reduce((sum, line) => sum + line.quantity, 0) * 1000) / 1000;
  const total = lines.reduce((sum, line) => sum + getItemPrice(line) * line.quantity, 0);
  const items = t(count === 1 ? 'common.item_count_one' : 'common.item_count_other', { count });

  return (
    <div className="flex flex-shrink-0 gap-2 border-t border-border bg-card p-3 lg:hidden">
      {savedBill && count === 0 && <SavedBillButton bill={savedBill} className="h-14 flex-1 text-base" />}
      <Button
        variant={count > 0 && !open ? 'default' : 'outline'}
        size="xl"
        className="min-w-0 flex-1 justify-between gap-3 px-4 text-base"
        onClick={onOpen}
        data-testid="cart-bar"
      >
        <span className="truncate tabular-nums">
          {[
            count > 0 && t('common.items_total', { items, amount: formatCurrency(total) }),
            selectedOrderType && orderTypeLabel(selectedOrderType),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span className="font-semibold">{t('cart.view_order')}</span>
      </Button>
    </div>
  );
}

export default function POS() {
  const {
    setSelectedItem,
    addToOrder,
    loading,
    error,
    isMenuInteractionDisabled,
    isInitializing,
  } = usePOSStore(
    // Only what this page draws: a tap on a dish must not redraw the menu.
    useShallow((s) => ({
      setSelectedItem: s.setSelectedItem,
      addToOrder: s.addToOrder,
      loading: s.loading,
      error: s.error,
      isMenuInteractionDisabled: s.isMenuInteractionDisabled,
      menuLoading: s.menuLoading,
      profileLoading: s.profileLoading,
      isInitializing: s.isInitializing,
    })),
  );

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isCartOpen, setIsCartOpen] = useState(false);
  // The order just saved for later, until the next one starts.
  const [savedBill, setSavedBill] = useState<string | null>(null);
  const displayLoaded = useLoadRegisterDisplay();
  const closeCart = useCallback(() => setIsCartOpen(false), []);

  const handleItemClick = useCallback(
    (item: MenuItem) => {
      if (isMenuInteractionDisabled()) return;
      addToOrder({ ...item, quantity: 1 });
    },
    [addToOrder, isMenuInteractionDisabled],
  );

  const handleItemOptions = useCallback(
    (item: MenuItem) => {
      if (isMenuInteractionDisabled()) return;
      setSelectedItem(item);
      setIsDialogOpen(true);
    },
    [setSelectedItem, isMenuInteractionDisabled],
  );

  if (isInitializing || !displayLoaded) {
    return <InitialLoader />;
  }

  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <ErrorState title={t('pos.failed_to_load')} description={error} onRetry={() => window.location.reload()} />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Spinner message={t('common.loading_menu_items')} />
      </div>
    );
  }

  return (
    <div className="relative flex flex-1 h-full min-h-0 overflow-hidden">
      <Sidebar disabled={isMenuInteractionDisabled()} />
      <div className="flex-1 min-w-0 flex flex-col h-full min-h-0 overflow-hidden">
        <DishTabs disabled={isMenuInteractionDisabled()} />
        <MenuList onItemClick={handleItemClick} onItemOptions={handleItemOptions} />
        <CartBar open={isCartOpen} onOpen={() => setIsCartOpen(true)} savedBill={savedBill} />
      </div>
      {isCartOpen && (
        <div className="absolute inset-0 z-20 bg-foreground/40 lg:hidden" onClick={closeCart} aria-hidden />
      )}
      <OrderPanel open={isCartOpen} onClose={closeCart} savedBill={savedBill} onSavedBill={setSavedBill} />
      {isDialogOpen && <ProductDialog onClose={() => setIsDialogOpen(false)} />}
    </div>
  );
}
