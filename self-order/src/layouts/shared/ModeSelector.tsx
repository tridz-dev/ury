import type { PortalMode } from '../../lib/entry'

interface ModeSelectorProps {
  /** Branch or profile from the link, shown as the restaurant name. */
  branch: string | null
  onChoose: (mode: PortalMode) => void
}

/**
 * How would you like to order? Shown for a branch link that came without a
 * `mode`. Dine in has no button of its own: a table is only reachable through
 * the QR code on it, so that option is an instruction.
 */
function ModeSelector({ branch, onChoose }: ModeSelectorProps) {
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-4 py-8">
      <header className="text-center">
        {branch && <p className="text-sm text-muted-foreground">{branch}</p>}
        <h1 className="text-xl font-semibold">How would you like to order?</h1>
      </header>
      <button
        type="button"
        onClick={() => onChoose('takeaway')}
        className="rounded-lg border p-4 text-start active:scale-[0.98]"
      >
        <span className="block font-medium">Pickup</span>
        <span className="block text-sm text-muted-foreground">Order now, collect and pay at the counter.</span>
      </button>
      <button
        type="button"
        onClick={() => onChoose('delivery')}
        className="rounded-lg border p-4 text-start active:scale-[0.98]"
      >
        <span className="block font-medium">Delivery</span>
        <span className="block text-sm text-muted-foreground">We bring it to you. Pay cash on delivery.</span>
      </button>
      <div className="rounded-lg border border-dashed p-4 text-start" data-testid="dine-in-hint">
        <span className="block font-medium">Dine in</span>
        <span className="block text-sm text-muted-foreground">Scan the QR code on your table to order from it.</span>
      </div>
    </div>
  )
}

export default ModeSelector
