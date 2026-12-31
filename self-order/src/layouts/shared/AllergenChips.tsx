import type { MenuItem } from '../../lib/api'

// Small code chips (for example GLU, MLK); the full name is the tooltip.
function AllergenChips({ allergens }: { allergens?: MenuItem['allergens'] }) {
  if (!allergens || allergens.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1" data-testid="allergen-chips">
      {allergens.map((a) => (
        <span
          key={a.name}
          title={a.name}
          className="rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-800"
        >
          {a.icon ? `${a.icon} ` : ''}{a.code}
        </span>
      ))}
    </div>
  )
}

export default AllergenChips
