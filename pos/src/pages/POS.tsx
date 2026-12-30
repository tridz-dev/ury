import { useCallback, useState } from 'react';
import { t } from '../i18n';
import { ShoppingBag, Star, TrendingUp } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { cn, Button, Spinner } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import Sidebar from '../components/Sidebar';
import OrderPanel from '../components/OrderPanel';
import ProductDialog from '../components/ProductDialog';
import MenuList from '../components/MenuList';
import ErrorState from '../components/common/ErrorState';
import { usePOSStore, type MenuItem } from '../store/pos-store';
import { orderTypeLabel } from '../data/order-types';
import InitialLoader from '../components/InitialLoader';

/** Under 1024px the cart is a drawer: this bar shows what is in it and opens it. */
function CartBar({ onOpen }: { onOpen: () => void }) {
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
    <div className="flex-shrink-0 border-t border-border bg-card p-2 lg:hidden">
      <Button size="lg" variant="outline" className="w-full justify-between gap-3" onClick={onOpen} data-testid="cart-bar">
        <span className="flex min-w-0 items-center gap-2">
          <ShoppingBag className="w-5 h-5" />
          <span className="truncate">
            {t('common.items_total', { items, amount: formatCurrency(total) })}
            {selectedOrderType && ` · ${orderTypeLabel(selectedOrderType)}`}
          </span>
        </span>
        <span className="font-semibold text-primary">{t('cart.view_order')}</span>
      </Button>
    </div>
  );
}

export default function POS() {
  const {
    quickFilter,
    setQuickFilter,
    setSelectedItem,
    addToOrder,
    loading,
    error,
    isMenuInteractionDisabled,
    isInitializing,
  } = usePOSStore(
    // Only what this page draws: a tap on a dish must not redraw the menu.
    useShallow((s) => ({
      quickFilter: s.quickFilter,
      setQuickFilter: s.setQuickFilter,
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

  const QuickFilterButton = ({ filter, icon: Icon, label }: {
    filter: 'all' | 'special';
    icon: React.ElementType;
    label: string;
  }) => (
    <Button
      variant="outline"
      onClick={() => setQuickFilter(filter)}
      aria-pressed={quickFilter === filter}
      className={cn(
        'h-11 flex-shrink-0 rounded-full px-4',
        quickFilter === filter && 'border-primary bg-primary-tint text-primary',
      )}
      disabled={isMenuInteractionDisabled()}
    >
      <Icon className="w-4 h-4" />
      {label}
    </Button>
  );

  if (isInitializing) {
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
        <div className="p-2 bg-card border-b border-border flex-shrink-0 space-y-2">
          <Sidebar variant="chips" disabled={isMenuInteractionDisabled()} />
          <div className="flex items-center gap-2 overflow-x-auto">
            <QuickFilterButton filter="all" icon={Star} label={t('common.all')} />
            <QuickFilterButton filter="special" icon={TrendingUp} label={t('menu.special_items')} />
          </div>
        </div>

        <MenuList onItemClick={handleItemClick} onItemOptions={handleItemOptions} />
        <CartBar onOpen={() => setIsCartOpen(true)} />
      </div>
      {isCartOpen && (
        <div className="absolute inset-0 z-20 bg-foreground/40 lg:hidden" onClick={closeCart} aria-hidden />
      )}
      <OrderPanel open={isCartOpen} onClose={closeCart} />
      {isDialogOpen && <ProductDialog onClose={() => setIsDialogOpen(false)} />}
    </div>
  );
}
