import type { MenuItem } from '../../lib/api'

// Small code chips (for example GLU, MLK). The full allergen name is the
// tooltip and the accessible name, because the code alone is not readable
// aloud. amber-900 on amber-100 is about 9:1 contrast.
function AllergenChips({ allergens }: { allergens?: MenuItem['allergens'] }) {
  if (!allergens || allergens.length === 0) return null
  return (
    <div
      role="list"
      aria-label="Allergens"
      className="flex flex-wrap gap-1"
      data-testid="allergen-chips"
    >
      {allergens.map((a) => (
        <span
          key={a.name}
          role="listitem"
          title={a.label || a.name}
          aria-label={a.label || a.name}
          className="rounded bg-amber-100 px-1 py-0.5 text-[11px] font-semibold leading-none tracking-wide text-amber-900"
        >
          {a.icon ? `${a.icon} ` : ''}{a.code}
        </span>
      ))}
    </div>
  )
}

export default AllergenChips
