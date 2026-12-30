import { useEffect, useId, useRef } from 'react';
import { Grid3x3, Image, LayoutList, List, type LucideIcon } from 'lucide-react';
import { Button, cn, selectedClass } from '@ury/ui';
import { t } from '../i18n';
import {
  DEFAULT_DISPLAY,
  useRegisterDisplayStore,
  viewFor,
  type DishView,
  type DisplaySize,
} from '../lib/register-display';
import { usePOSStore } from '../store/pos-store';

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: string; icon?: LucideIcon }[];
  onChange: (value: T) => void;
}

function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-muted-foreground">{label}</legend>
      <div className="grid grid-cols-2 gap-2">
        {options.map(({ value: option, label: text, icon: Icon }) => (
          <label
            key={option}
            className={cn(
              'flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border border-border px-3 text-sm font-medium leading-tight',
              'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
              option === value && selectedClass,
            )}
          >
            <input
              type="radio"
              name={name}
              value={option}
              checked={option === value}
              onChange={() => onChange(option)}
              className="sr-only"
            />
            {Icon && <Icon className="h-4 w-4 flex-shrink-0" />}
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Sits over the order, so the dishes behind it change as the cashier chooses. */
export default function RegisterDisplayPanel({ onClose }: { onClose: () => void }) {
  const dishes = useRegisterDisplayStore((s) => s.dishes);
  const size = useRegisterDisplayStore((s) => s.size);
  const choose = useRegisterDisplayStore((s) => s.choose);
  const reset = useRegisterDisplayStore((s) => s.reset);
  const hasPhotos = usePOSStore((s) => Boolean(s.posProfile?.show_image) && s.menuItems.some((item) => item.image));

  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => panel.current?.querySelector<HTMLInputElement>('input:checked')?.focus(), []);

  const views: { value: DishView; label: string; icon: LucideIcon }[] = [
    ...(hasPhotos
      ? [
          { value: 'small-pictures' as const, label: t('display.small_pictures'), icon: LayoutList },
          { value: 'large-pictures' as const, label: t('display.large_pictures'), icon: Image },
        ]
      : []),
    { value: 'no-pictures', label: t('display.no_pictures'), icon: Grid3x3 },
    { value: 'list', label: t('display.list'), icon: List },
  ];
  const sizes: { value: DisplaySize; label: string }[] = [
    { value: 'comfortable', label: t('display.comfortable') },
    { value: 'compact', label: t('display.compact') },
  ];

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={t('display.title')}
      className="absolute end-0 top-full z-50 mt-2 w-80 space-y-4 rounded-lg border border-border bg-card p-4 shadow-lg"
    >
      <Choice
        label={t('display.dishes')}
        value={viewFor(dishes, hasPhotos)}
        options={views}
        onChange={(value) => choose({ dishes: value })}
      />
      <Choice label={t('display.size')} value={size} options={sizes} onChange={(value) => choose({ size: value })} />
      <div className="flex justify-between">
        <Button
          variant="ghost"
          size="touch"
          className="-ms-3 px-3 text-muted-foreground"
          onClick={reset}
          disabled={dishes === DEFAULT_DISPLAY.dishes && size === DEFAULT_DISPLAY.size}
        >
          {t('display.reset')}
        </Button>
        <Button variant="chrome" size="touch" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    </div>
  );
}
