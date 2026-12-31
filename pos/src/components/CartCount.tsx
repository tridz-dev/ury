import { usePOSStore } from '../store/pos-store';

/** How many of a dish are in the cart, on its tile. Reads the cart itself, so a tap redraws only this. */
export default function CartCount({ id }: { id: string }) {
  const count = usePOSStore((s) =>
    Math.round((s.activeOrders ?? []).reduce((sum, line) => (line.id === id ? sum + line.quantity : sum), 0) * 1000) / 1000,
  );
  if (count <= 0) return null;
  return (
    <span
      data-testid="tile-count"
      className="flex min-h-5 min-w-5 flex-shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-sm font-semibold tabular-nums text-primary-foreground"
    >
      {count}
    </span>
  );
}
