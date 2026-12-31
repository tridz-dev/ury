import { FC, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cn, surfaceClass } from '@ury/ui';
import type { DishView } from '../lib/register-display';
import { formatCurrency } from '@ury/core';
import { t, tData } from '../i18n';
import {
  getAvailabilityMessage,
  getItemAvailability,
  ItemAvailability,
} from '../lib/availability-api';

const HOLD_MS = 500;
/** How far a finger may drift before a hold counts as a scroll. */
const HOLD_SLOP_PX = 10;

interface MenuCardProps {
  id: string;
  name: string;
  price: number;
  item_image: string | null;
  course?: string;
  item: string;
  onClick?: () => void;
  /** Opens notes, variants and add-ons: press and hold, right click, or Shift+Enter. */
  onOptions?: () => void;
  /** Shown beside the price: how many are in the cart. */
  count?: ReactNode;
  disabled?: boolean;
  branch?: string;
  company?: string;
  availability?: ItemAvailability | null;
  showImage?: boolean;
  view?: DishView;
  compact?: boolean;
}

const MenuCard: FC<MenuCardProps> = ({
  name,
  price,
  item_image,
  course,
  item,
  onClick,
  onOptions,
  count,
  disabled,
  branch,
  company,
  availability: propAvailability,
  showImage = true,
  view = 'small-pictures',
  compact = false,
}) => {
  const [internalAvailability, setInternalAvailability] = useState<ItemAvailability | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (propAvailability !== undefined) {
      return;
    }
    if (!branch || !company || !item) {
      setInternalAvailability(null);
      return;
    }
    getItemAvailability({ item_code: item, branch, company })
      .then((result) => {
        if (!cancelled) setInternalAvailability(result);
      })
      .catch(() => {
        if (!cancelled) setInternalAvailability(null);
      });
    return () => {
      cancelled = true;
    };
  }, [item, branch, company, propAvailability]);

  const availability = propAvailability !== undefined ? propAvailability : internalAvailability;

  // `available_qty == null` means "unconstrained" (e.g. an "Always
  // Available" override) -- never treat it as zero/out-of-stock.
  const isUnavailable =
    !!availability &&
    (!availability.sellable ||
      (availability.available_qty != null && availability.available_qty <= 0));
  const unavailableMessage = isUnavailable
    ? getAvailabilityMessage(availability?.reason_code)
    : null;

  // Stock state is shown only where the cashier has to act on it: low, or not for sale.
  const lowStock = !isUnavailable && availability?.available_qty != null && availability.available_qty < 5;
  const stockText = isUnavailable
    ? unavailableMessage || t('menu.unavailable')
    : lowStock
      ? t('menu.qty_left', { qty: availability?.available_qty ?? 0 })
      : null;

  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [item_image]);
  const inList = view === 'list';
  const large = view === 'large-pictures';
  // No image element at all where pictures are off, so none is downloaded.
  const showPhoto = showImage && !inList && view !== 'no-pictures' && Boolean(item_image) && !imageFailed;

  const detailsId = useId();
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  // The click that ends a hold must not also add the dish.
  const held = useRef(false);

  const endHold = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => endHold, []);

  const openOptions = () => {
    endHold();
    held.current = true;
    onOptions?.();
  };

  const nameText = (
    <span
      // A name in another script than the screen is cut at its own end.
      dir="auto"
      className={cn(
        'text-start rtl:text-right',
        inList
          ? 'me-auto truncate text-base font-medium'
          : 'line-clamp-2 break-words text-sm font-semibold leading-5',
      )}
    >
      {name}
    </span>
  );
  // A dish that cannot be sold says why instead of what it would cost.
  const priceText = isUnavailable ? stockText : formatCurrency(price);
  const lowText = lowStock && <span className="whitespace-nowrap font-medium text-warning">{stockText}</span>;

  return (
    <button
      type="button"
      aria-label={name}
      aria-describedby={detailsId}
      aria-keyshortcuts={onOptions ? 'Shift+Enter' : undefined}
      title={course}
      disabled={disabled || isUnavailable}
      className={cn(
        'relative flex w-full touch-manipulation select-none overflow-hidden bg-card text-start text-card-foreground transition-colors active:bg-primary-tint [-webkit-touch-callout:none]',
        inList
          ? cn('items-center gap-2 border-b border-e border-border px-3 hover:bg-muted', compact ? 'h-11' : 'h-12')
          // No resting shadow: on hundreds of cards it is paint work with every dish added.
          : cn(surfaceClass, 'shadow-none hover:border-hair2 hover:shadow'),
        !inList && (large ? cn('flex-col', compact ? 'min-h-40' : 'min-h-48') : compact ? 'min-h-16' : 'min-h-20'),
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        isUnavailable && 'bg-transparent text-muted-foreground',
      )}
      onClick={() => {
        if (held.current) {
          held.current = false;
          return;
        }
        onClick?.();
      }}
      onPointerDown={(e) => {
        held.current = false;
        if (!onOptions || (e.pointerType === 'mouse' && e.button !== 0)) return;
        endHold();
        hold.current = { timer: setTimeout(openOptions, HOLD_MS), x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        const start = hold.current;
        if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > HOLD_SLOP_PX) endHold();
      }}
      onPointerUp={endHold}
      onPointerCancel={endHold}
      onPointerLeave={endHold}
      onContextMenu={(e) => {
        if (!onOptions) return;
        e.preventDefault();
        // Touch screens send this for the hold itself, which may have opened the options already.
        if (!held.current) openOptions();
      }}
      onKeyDown={(e) => {
        held.current = false;
        if (onOptions && e.key === 'Enter' && e.shiftKey) {
          e.preventDefault();
          onOptions();
        }
      }}
    >
      {showPhoto && (
        <img
          src={item_image!}
          alt={name}
          draggable={false}
          loading="lazy"
          className={cn(
            'flex-shrink-0 bg-muted object-cover',
            large ? cn('w-full', compact ? 'h-20' : 'h-28') : cn('self-stretch [contain:size]', compact ? 'w-16' : 'w-18'),
            isUnavailable && 'opacity-50 grayscale',
          )}
          onError={() => setImageFailed(true)}
        />
      )}
      {/* A quiet surface where the photo would be, so names line up across a row. */}
      {large && !showPhoto && <span aria-hidden className={cn('w-full bg-secondary', compact ? 'h-20' : 'h-28')} />}
      {inList ? (
        <>
          {nameText}
          <span id={detailsId} className="flex flex-shrink-0 items-center gap-2 text-sm">
            {lowText}
            {count}
            <span className="min-w-16 text-end text-base font-semibold tabular-nums text-foreground">{priceText}</span>
          </span>
        </>
      ) : (
        <span
          className={cn(
            'flex min-w-0 flex-col justify-between',
            large ? 'py-1' : 'py-px',
            'px-2.5',
            large ? 'w-full flex-1' : 'flex-1',
          )}
        >
          <span className="block min-w-0">
            {nameText}
            {/* The card cuts a long one: a clip of its own would cost a paint layer on every card. */}
            {course && !compact && <span className="block whitespace-nowrap text-xs text-text-tertiary">{tData(course)}</span>}
          </span>
          <span id={detailsId} className="flex min-h-5 flex-shrink-0 items-center gap-2 text-sm text-muted-foreground">
            <span className={cn('me-auto truncate tabular-nums', !isUnavailable && 'font-semibold text-foreground')}>{priceText}</span>
            {lowText}
            {count}
          </span>
        </span>
      )}
    </button>
  );
};

export default MenuCard;
