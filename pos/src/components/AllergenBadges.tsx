import { FC } from 'react';

export interface Allergen {
  name: string;
  /** Translated name for the user's language; falls back to `name`. */
  label?: string;
  code: string;
  icon?: string | null;
}

interface AllergenBadgesProps {
  allergens?: Allergen[];
  className?: string;
  /**
   * Hide the icon when the nearest `@container` ancestor is narrow (menu
   * cards on small screens), so chips stay short and wrap two per row
   * instead of one. Only the code remains; the full name is the tooltip.
   */
  iconsNeedRoom?: boolean;
}

// Small code chips (for example GLU, MLK). The full allergen name is the
// tooltip and the accessible name, because the code alone is not readable
// aloud. amber-900 on amber-100 is about 9:1 contrast.
const AllergenBadges: FC<AllergenBadgesProps> = ({ allergens, className, iconsNeedRoom }) => {
  if (!allergens || allergens.length === 0) return null;
  return (
    <div
      role="list"
      aria-label="Allergens"
      className={`flex flex-wrap gap-1 ${className || ''}`}
      data-testid="allergen-badges"
    >
      {allergens.map((a) => (
        <span
          key={a.name}
          role="listitem"
          title={a.label || a.name}
          aria-label={a.label || a.name}
          className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 py-0.5 text-[11px] font-semibold leading-none tracking-wide text-amber-900"
        >
          {a.icon ? (
            <span
              aria-hidden="true"
              className={iconsNeedRoom ? 'hidden [@container_(min-width:150px)]:inline' : undefined}
            >
              {a.icon}
            </span>
          ) : null}
          {a.code}
        </span>
      ))}
    </div>
  );
};

export default AllergenBadges;
