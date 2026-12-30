import { FC, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cn } from '@ury/ui';
import { formatCurrency } from '@ury/core';
import { t } from '../i18n';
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
  const showPhoto = showImage && Boolean(item_image) && !imageFailed;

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

  return (
    <button
      type="button"
      aria-label={name}
      aria-describedby={detailsId}
      aria-keyshortcuts={onOptions ? 'Shift+Enter' : undefined}
      title={course}
      disabled={disabled || isUnavailable}
      className={cn(
        'relative flex h-20 w-full touch-manipulation select-none overflow-hidden rounded-lg border border-border bg-card text-start text-card-foreground transition-colors [-webkit-touch-callout:none]',
        'hover:border-hair2 active:bg-primary-tint',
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
          className={cn('h-full w-14 flex-shrink-0 lg:w-16 object-cover', isUnavailable && 'opacity-50 grayscale')}
          onError={() => setImageFailed(true)}
        />
      )}
      <span className="flex h-full min-w-0 flex-1 flex-col justify-between px-3 py-2">
        <span className="line-clamp-2 text-sm font-semibold leading-5">{name}</span>
        <span id={detailsId} className="flex h-5 items-center gap-2 text-sm text-muted-foreground">
          {/* A dish that cannot be sold says why instead of what it would cost. */}
          <span className="me-auto truncate tabular-nums">{isUnavailable ? stockText : formatCurrency(price)}</span>
          {lowStock && <span className="whitespace-nowrap font-medium text-warning">{stockText}</span>}
          {count}
        </span>
      </span>
    </button>
  );
};

export default MenuCard;
