import { Grid3X3 } from 'lucide-react';
import { CategoryIcon } from '../lib/category-icons';
import { usePOSStore } from '../store/pos-store';
import { SidebarContainer, SidebarCard, SidebarActiveIndicator, sidebarItemVariants, Button, Badge, cn } from '@ury/ui';
import { useShallow } from 'zustand/react/shallow';
import { t, tData } from '../i18n';

interface SidebarProps {
  disabled?: boolean;
  /** `rail` is the column from 1024px up; `chips` is the row used below that. */
  variant?: 'rail' | 'chips';
}

const Sidebar = ({ disabled, variant = 'rail' }: SidebarProps) => {
  const { selectedCategory, setSelectedCategory, menuItems, categories } = usePOSStore(
    useShallow((s) => ({
      selectedCategory: s.selectedCategory,
      setSelectedCategory: s.setSelectedCategory,
      menuItems: s.menuItems,
      categories: s.categories,
    })),
  );

  // Count items per category
  const getCategoryCount = (category: string) => menuItems.filter(item => item.course === category).length;

  if (variant === 'chips') {
    const chips = [
      { name: '', label: t('pos_sidebar.all_items'), count: menuItems.length },
      ...categories.map((category) => ({
        name: category.name,
        label: tData(category.label),
        count: getCategoryCount(category.name),
      })),
    ];
    return (
      <nav aria-label={t('pos_sidebar.categories')} className="flex gap-2 overflow-x-auto lg:hidden">
        {chips.map((chip) => (
          <Button
            key={chip.name}
            variant="outline"
            aria-pressed={selectedCategory === chip.name}
            onClick={() => setSelectedCategory(chip.name)}
            className={cn(
              'h-11 flex-shrink-0 rounded-full px-4',
              selectedCategory === chip.name && 'border-primary bg-primary-tint text-primary',
            )}
            disabled={disabled}
          >
            {chip.label}
            <span className="text-xs text-muted-foreground tabular-nums">{chip.count}</span>
          </Button>
        ))}
      </nav>
    );
  }

  return (
    <SidebarContainer disabled={disabled} className="hidden lg:flex">
      {/* Categories List */}
      <nav className="flex-1 p-3 overflow-y-auto">
        <SidebarCard className="p-2">
          {/* Section Title */}
          <h2 className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2 px-1">
            {t('pos_sidebar.categories')}
          </h2>

          {/* All Items */}
          <Button
            onClick={() => setSelectedCategory('')}
            variant="ghost"
            className={cn(sidebarItemVariants({ active: selectedCategory === '' }), 'h-11 mb-1')}
            disabled={disabled}
          >
            {/* Active indicator bar */}
            {selectedCategory === '' && <SidebarActiveIndicator />}

            <div className="flex items-center gap-3 ms-1">
              <Grid3X3 className="w-4 h-4 text-muted-foreground" />
              <span>{t('pos_sidebar.all_items')}</span>
            </div>

            <Badge variant="secondary" size="sm" className="text-xs min-w-6 text-center">
              {menuItems.length}
            </Badge>
          </Button>

          {/* Divider */}
          <div className="h-px bg-border my-2 mx-1" />

          {/* Category Items */}
          <div className="space-y-1">
            {categories.map((category) => {
              const count = getCategoryCount(category.name);
              const isActive = selectedCategory === category.name;
              return (
                <Button
                  key={category.name}
                  onClick={() => setSelectedCategory(category.name)}
                  variant="ghost"
                  className={cn(sidebarItemVariants({ active: isActive }), 'h-auto min-h-11 whitespace-normal')}
                  disabled={disabled}
                >
                  {/* Active indicator bar */}
                  {isActive && <SidebarActiveIndicator />}
                  <div className="flex items-center gap-3 ms-1">
                    <CategoryIcon
                      name={category.icon}
                      courseName={category.name}
                      className="w-4 h-4 text-muted-foreground flex-shrink-0"
                    />
                    <span className="text-start">{tData(category.label)}</span>
                  </div>
                  <Badge variant="secondary" size="sm" className="text-xs min-w-6 text-center">
                    {count}
                  </Badge>
                </Button>
              );
            })}
          </div>
        </SidebarCard>
      </nav>
    </SidebarContainer>
  );
};

export default Sidebar;
