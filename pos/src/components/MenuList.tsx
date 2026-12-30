import { memo, useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { usePOSStore, type MenuItem } from '../store/pos-store';
import MenuCard from './MenuCard';
import ErrorState from './common/ErrorState';
import type { ItemAvailability } from '../lib/availability-api';
import { Spinner } from '@ury/ui';
import { cn } from '@ury/ui';
import { t } from '../i18n';
import { useMenuAvailability, sortMenuItemsByAvailability } from '../lib/use-menu-availability';

interface MenuListProps {
  onItemClick: (item: MenuItem) => void;
  onItemOptions?: (item: MenuItem) => void;
}

interface TileProps extends MenuListProps {
  item: MenuItem;
  disabled: boolean;
  branch?: string;
  company?: string;
  availability?: ItemAvailability;
  showImage: boolean;
}

/** One dish; redrawn only when the dish itself changes. */
const Tile = memo(function Tile({ item, onItemClick, onItemOptions, disabled, ...rest }: TileProps) {
  return (
    <MenuCard
      id={item.id}
      name={item.name}
      price={item.price}
      item_image={item.image}
      course={item.course_label || item.course}
      item={item.item}
      onClick={() => onItemClick(item)}
      onOptions={onItemOptions && (() => onItemOptions(item))}
      disabled={disabled}
      {...rest}
    />
  );
});

const MenuList: React.FC<MenuListProps> = ({ onItemClick, onItemOptions }) => {
  const {
    menuItems,
    menuLoading,
    error,
    selectedCategory,
    searchQuery,
    quickFilter,
    fetchMenuItems,
    isMenuInteractionDisabled,
    isOrderInteractionDisabled,
    posProfile
  } = usePOSStore(
    useShallow((s) => ({
      menuItems: s.menuItems,
      menuLoading: s.menuLoading,
      error: s.error,
      selectedCategory: s.selectedCategory,
      searchQuery: s.searchQuery,
      quickFilter: s.quickFilter,
      fetchMenuItems: s.fetchMenuItems,
      isMenuInteractionDisabled: s.isMenuInteractionDisabled,
      isOrderInteractionDisabled: s.isOrderInteractionDisabled,
      posProfile: s.posProfile,
      profileLoading: s.profileLoading,
      orderLoading: s.orderLoading,
    })),
  );

  useEffect(() => {
    fetchMenuItems();
  }, [fetchMenuItems]);

  const { availabilityMap } = useMenuAvailability(
    menuItems,
    posProfile?.branch,
    posProfile?.company
  );

  const filteredItems = useMemo(() => {
    const filtered = menuItems.filter(item => {
      const searchTerm = searchQuery.toLowerCase();
      const matchesCategory = !selectedCategory || item.course === selectedCategory;
      const matchesSearch = !searchQuery || 
        item.name.toLowerCase().includes(searchTerm) ||
        item.item.toLowerCase().includes(searchTerm);
      const matchesFilter = quickFilter === 'all' || 
        (quickFilter === 'special' && item.special_dish === 1);
      
      return matchesCategory && matchesSearch && matchesFilter;
    });

    return sortMenuItemsByAvailability(filtered, availabilityMap);
  }, [menuItems, selectedCategory, searchQuery, quickFilter, availabilityMap]);

  const isInteractionDisabled = isMenuInteractionDisabled() || isOrderInteractionDisabled();

  return (
    <div className="flex-1 min-h-0 overflow-auto bg-muted [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
      <div className="max-w-screen-xl mx-auto p-3 pb-8">
        {menuLoading ? (
          <div className="h-96">
            <Spinner message={t('common.loading_menu_items')} />
          </div>
        ) : error ? (
          <ErrorState
            title={t('common.error_loading_menu_items')}
            description={error}
            onRetry={() => fetchMenuItems()}
          />
        ) : filteredItems.length === 0 ? (
          <div className="flex items-center justify-center h-96">
            <div className="text-muted-foreground text-center">
              <p className="text-lg font-medium">{t('common.no_items_found')}</p>
              <p className="text-sm mt-2">{t('common.try_adjusting_filters')}</p>
            </div>
          </div>
        ) : (
          <div className={cn(
            // As many columns as fit, so names stay readable beside the cart.
            "grid grid-cols-[repeat(auto-fill,minmax(theme(spacing.36),1fr))] gap-3",
            isInteractionDisabled && "opacity-50 pointer-events-none"
          )}>
            {filteredItems.map((item) => (
              <Tile
                key={item.id}
                item={item}
                onItemClick={onItemClick}
                onItemOptions={onItemOptions}
                disabled={isInteractionDisabled}
                branch={posProfile?.branch}
                company={posProfile?.company}
                availability={availabilityMap[item.item]}
                showImage={Boolean(posProfile?.show_image)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default memo(MenuList);
