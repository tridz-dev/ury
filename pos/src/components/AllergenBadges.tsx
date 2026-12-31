import { FC } from 'react';

export interface Allergen {
  name: string;
  code: string;
  icon?: string | null;
}

interface AllergenBadgesProps {
  allergens?: Allergen[];
  className?: string;
}

// Small code chips (for example GLU, MLK); the full name is the tooltip.
const AllergenBadges: FC<AllergenBadgesProps> = ({ allergens, className }) => {
  if (!allergens || allergens.length === 0) return null;
  return (
    <div className={`flex flex-wrap gap-1 ${className || ''}`} data-testid="allergen-badges">
      {allergens.map((a) => (
        <span
          key={a.name}
          title={a.name}
          className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-800"
        >
          {a.icon ? <span aria-hidden="true">{a.icon}</span> : null}
          {a.code}
        </span>
      ))}
    </div>
  );
};

export default AllergenBadges;
