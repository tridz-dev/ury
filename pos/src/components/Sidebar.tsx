import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Button, cn, selectedClass } from '@ury/ui';
import { usePOSStore } from '../store/pos-store';
import { useCompact } from '../lib/register-display';
import { t, tData } from '../i18n';

interface SidebarProps {
  disabled?: boolean;
}

/** The one place that filters the menu: every dish, special dishes, or one category. Same at every width. */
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

  const choose = (category: string, filter: 'all' | 'special' = 'all') => {
    setSelectedCategory(category);
    setQuickFilter(filter);
  };

  // A category without a dish leads nowhere.
  const filled = new Set(menuItems.map((item) => item.course));
  const shown = categories.filter((category) => filled.has(category.name) || selectedCategory === category.name);

  const entries = [
    { key: 'all', label: t('pos_sidebar.all_items'), active: !special && !selectedCategory, onClick: () => choose('') },
    ...(special || menuItems.some((item) => item.special_dish === 1)
      ? [{ key: 'special', label: t('menu.special_items'), active: special, onClick: () => choose('', 'special') }]
      : []),
    ...shown.map((category) => ({
      key: `category-${category.name}`,
      label: tData(category.label),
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
          direction === 1 ? 'bottom-0 border-t border-border' : 'top-0 border-b border-border',
        )}
      >
        <Icon className="h-5 w-5" />
      </button>
    );
  };

  return (
    <nav
      aria-label={t('pos_sidebar.categories')}
      className="relative h-full min-h-0 w-32 flex-shrink-0 border-e border-border bg-card lg:w-36 xl:w-44"
    >
      <div
        ref={scroller}
        onScroll={measure}
        className="h-full overflow-y-auto p-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {entries.map((entry) => (
          <Button
            key={entry.key}
            variant="ghost"
            aria-pressed={entry.active}
            onClick={entry.onClick}
            disabled={disabled}
            className={cn(
              compact ? 'min-h-11 py-1' : 'min-h-12 py-2',
              'h-auto w-full justify-start whitespace-normal rounded-lg border border-transparent px-3 text-start text-sm leading-tight focus-visible:ring-inset focus-visible:ring-offset-0',
              entry.active
                ? cn(selectedClass, 'font-semibold hover:bg-primary-tint hover:text-primary')
                : 'text-muted-foreground',
            )}
          >
            {entry.label}
          </Button>
        ))}
      </div>
      {more.up && edge(-1)}
      {more.down && edge(1)}
    </nav>
  );
};

export default Sidebar;
