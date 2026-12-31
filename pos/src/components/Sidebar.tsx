import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, LayoutGrid } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { cn, NavPanel, NavPanelItem } from '@ury/ui';
import { CategoryIcon } from '../lib/category-icons';
import { usePOSStore } from '../store/pos-store';
import { useCompact } from '../lib/register-display';
import { t, tData } from '../i18n';

interface SidebarProps {
  disabled?: boolean;
}

/** The categories of the menu, every dish first. Same at every width. Special dishes are a tab above the dishes. */
const Sidebar = ({ disabled }: SidebarProps) => {
  const { selectedCategory, setSelectedCategory, quickFilter, setQuickFilter, menuItems, categories } = usePOSStore(
    useShallow((s) => ({
      selectedCategory: s.selectedCategory,
      setSelectedCategory: s.setSelectedCategory,
      quickFilter: s.quickFilter,
      setQuickFilter: s.setQuickFilter,
      menuItems: s.menuItems,
      categories: s.categories,
    })),
  );
  const compact = useCompact();
  const special = quickFilter === 'special';

  const choose = (category: string) => {
    setSelectedCategory(category);
    setQuickFilter('all');
  };

  const counts = new Map<string, number>();
  for (const item of menuItems) counts.set(item.course, (counts.get(item.course) ?? 0) + 1);
  // A category without a dish leads nowhere.
  const shown = categories.filter((category) => counts.has(category.name) || selectedCategory === category.name);

  const entries = [
    {
      key: 'all',
      label: t('pos_sidebar.all_items'),
      icon: <LayoutGrid aria-hidden />,
      count: menuItems.length,
      active: !special && !selectedCategory,
      onClick: () => choose(''),
    },
    ...shown.map((category) => ({
      key: `category-${category.name}`,
      label: tData(category.label),
      icon: <CategoryIcon name={category.icon} courseName={category.name} />,
      count: counts.get(category.name) ?? 0,
      active: !special && selectedCategory === category.name,
      onClick: () => choose(category.name),
    })),
  ];

  // More categories than fit: say so at the edge they continue past.
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ up: false, down: false });
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const up = el.scrollTop > 1;
    const down = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setMore((was) => (was.up === up && was.down === down ? was : { up, down }));
  }, []);
  useEffect(() => {
    measure();
    if (typeof ResizeObserver === 'undefined' || !scroller.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, [measure, entries.length, compact]);

  const page = (direction: 1 | -1) =>
    scroller.current?.scrollBy({ top: direction * scroller.current.clientHeight * 0.75, behavior: 'smooth' });

  // For touch and mouse. The keyboard reaches every category without it.
  const edge = (direction: 1 | -1) => {
    const Icon = direction === 1 ? ChevronDown : ChevronUp;
    return (
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        data-testid={direction === 1 ? 'categories-down' : 'categories-up'}
        onClick={() => page(direction)}
        className={cn(
          'absolute inset-x-0 flex h-11 items-center justify-center bg-card text-foreground',
          direction === 1 ? 'bottom-0 border-t border-hair' : 'top-0 border-b border-hair',
        )}
      >
        <Icon className="h-5 w-5" />
      </button>
    );
  };

  return (
    <nav
      aria-label={t('pos_sidebar.categories')}
      className="flex h-full min-h-0 w-36 flex-shrink-0 flex-col bg-muted py-2 ps-2 lg:w-40 xl:w-52"
    >
      <NavPanel title={t('pos_sidebar.categories')} className="flex-1">
        <div className="relative min-h-0 flex-1">
          <div
            ref={scroller}
            onScroll={measure}
            className="h-full space-y-0.5 overflow-y-auto px-1.5 pb-1.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {entries.map(({ key, ...entry }) => (
              <NavPanelItem key={key} {...entry} disabled={disabled} className={compact ? 'py-1' : 'min-h-12'} />
            ))}
          </div>
          {more.up && edge(-1)}
          {more.down && edge(1)}
        </div>
      </NavPanel>
    </nav>
  );
};

// Its parent redraws with every dish added; this has nothing to do with the cart.
export default memo(Sidebar);
