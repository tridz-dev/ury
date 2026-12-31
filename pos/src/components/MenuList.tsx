import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { usePOSStore, type MenuItem } from '../store/pos-store';
import CartCount from './CartCount';
import MenuCard from './MenuCard';
import ErrorState from './common/ErrorState';
import type { ItemAvailability } from '../lib/availability-api';
import { Button, cn, Spinner } from '@ury/ui';
import { t } from '../i18n';
import { useCompact, useRegisterDisplayStore, viewFor, type DishView } from '../lib/register-display';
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
  view: DishView;
  compact: boolean;
}

/** As many columns as fit, so names stay readable beside the cart. */
const COLUMNS: Record<DishView, string> = {
  'small-pictures': 'grid-cols-[repeat(auto-fill,minmax(theme(spacing.48),1fr))]',
  'large-pictures': 'grid-cols-[repeat(auto-fill,minmax(theme(spacing.36),1fr))]',
  'no-pictures': 'grid-cols-[repeat(auto-fill,minmax(theme(spacing.32),1fr))]',
  list: 'grid-cols-[repeat(auto-fill,minmax(theme(spacing.72),1fr))]',
};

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
      count={<CartCount id={item.id} />}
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
    setSelectedCategory,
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
      setSelectedCategory: s.setSelectedCategory,
      isMenuInteractionDisabled: s.isMenuInteractionDisabled,
      isOrderInteractionDisabled: s.isOrderInteractionDisabled,
      posProfile: s.posProfile,
      profileLoading: s.profileLoading,
      orderLoading: s.orderLoading,
      // Read only to redraw: an unclear send stops the register.
      pendingSend: s.pendingSend,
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

  // A new category starts at its first dish.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [selectedCategory, quickFilter, searchQuery]);

  const showImage = Boolean(posProfile?.show_image);
  const hasPhotos = showImage && menuItems.some((item) => item.image);
  const view = viewFor(useRegisterDisplayStore((s) => s.dishes), hasPhotos);
  const compact = useCompact();

  // Another view keeps the dish at the top where it was. The store tells this before anything is redrawn.
  const grid = useRef<HTMLDivElement>(null);
  const topDish = useRef<Element | null>(null);
  useEffect(
    () =>
      useRegisterDisplayStore.subscribe(() => {
        const top = scroller.current?.getBoundingClientRect().top ?? 0;
        topDish.current = scroller.current?.scrollTop
          ? Array.from(grid.current?.children ?? []).find((dish) => dish.getBoundingClientRect().bottom > top) ?? null
          : null;
      }),
    [],
  );
  useLayoutEffect(() => {
    if (topDish.current && scroller.current) {
      scroller.current.scrollTop +=
        topDish.current.getBoundingClientRect().top - scroller.current.getBoundingClientRect().top;
    }
    topDish.current = null;
  }, [view, compact]);

  const isInteractionDisabled = isMenuInteractionDisabled() || isOrderInteractionDisabled();

  return (
    <div ref={scroller} className="flex-1 min-h-0 overflow-y-auto bg-muted">
      <div className="px-2 py-1 lg:px-3 xl:py-2">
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
          <div className="flex h-96 flex-col items-center justify-center text-center text-muted-foreground">
            <p className="text-base font-semibold text-foreground">{t('common.no_items_found')}</p>
            <p className="mt-1 text-sm">{t('common.try_adjusting_filters')}</p>
            {selectedCategory && (
              <Button variant="outline" size="touch" className="mt-4" onClick={() => setSelectedCategory('')}>
                {t('pos_sidebar.all_items')}
              </Button>
            )}
          </div>
        ) : (
          // A paint layer of its own: a change in the cart then does not rebuild the layers of hundreds of cards.
          <div ref={grid} data-testid="dishes" className={cn(
            'grid will-change-transform',
            COLUMNS[view],
            view === 'list' ? 'overflow-hidden rounded-lg border border-border bg-card' : compact ? 'gap-1' : 'gap-1 xl:gap-1.5',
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
                showImage={showImage}
                view={view}
                compact={compact}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default memo(MenuList);
