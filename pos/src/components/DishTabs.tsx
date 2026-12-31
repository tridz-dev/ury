import { LayoutGrid, Star } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Button, cn, raisedSelectedClass } from '@ury/ui';
import { usePOSStore } from '../store/pos-store';
import { t } from '../i18n';

/** Every dish or the special ones. Nothing where the menu has no special dish: there is nothing to choose. */
export default function DishTabs({ disabled }: { disabled?: boolean }) {
  const { quickFilter, setQuickFilter, setSelectedCategory, hasSpecial } = usePOSStore(
    useShallow((s) => ({
      quickFilter: s.quickFilter,
      setQuickFilter: s.setQuickFilter,
      setSelectedCategory: s.setSelectedCategory,
      hasSpecial: s.menuItems.some((item) => item.special_dish === 1),
    })),
  );
  const special = quickFilter === 'special';
  if (!hasSpecial && !special) return null;

  const tabs = [
    { key: 'all', label: t('menu.all_dishes'), Icon: LayoutGrid, active: !special, onClick: () => setQuickFilter('all') },
    {
      key: 'special',
      label: t('menu.special_items'),
      Icon: Star,
      active: special,
      // The special dishes of the whole menu, not of the category that was open.
      onClick: () => {
        setSelectedCategory('');
        setQuickFilter('special');
      },
    },
  ];

  return (
    <div role="group" aria-label={t('menu.filter')} className="flex flex-shrink-0 border-b border-hair2 bg-muted px-2 py-2 lg:px-3">
      <div className="flex max-w-full gap-1 rounded-lg bg-hair p-0.5">
        {tabs.map(({ key, label, Icon, active, onClick }) => (
          <Button
            key={key}
            variant="ghost"
            aria-pressed={active}
            disabled={disabled}
            onClick={onClick}
            className={cn('h-11 min-w-0 gap-2 px-4', active ? cn(raisedSelectedClass, 'hover:bg-card hover:text-primary') : 'text-muted-foreground')}
          >
            <Icon className="h-4 w-4" aria-hidden />
            <span className="truncate">{label}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}
