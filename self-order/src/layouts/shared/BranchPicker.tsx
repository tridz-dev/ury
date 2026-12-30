import { useEffect, useState } from 'react'
import { getWebBranches, type WebBranch } from '../../lib/api'
import type { PortalMode } from '../../lib/entry'
import { UryLogo } from './UryLogo'

interface BranchPickerProps {
  onChoose: (branch: string, mode: PortalMode) => void
}

const MODES: { mode: PortalMode; orderType: WebBranch['order_types'][number]; label: string; hint: string }[] = [
  { mode: 'takeaway', orderType: 'Take Away', label: 'Pickup', hint: 'Order now, collect and pay at the counter.' },
  { mode: 'delivery', orderType: 'Delivery', label: 'Delivery', hint: 'We bring it to you. Pay cash on delivery.' },
]

/**
 * Landing page for a link with no ordering code and no branch: pick a branch
 * (from the server's list of branches open for web ordering) and Pickup or
 * Delivery, then continue with the normal portal link.
 */
function BranchPicker({ onChoose }: BranchPickerProps) {
  const [branches, setBranches] = useState<WebBranch[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    getWebBranches()
      .then((list) => {
        if (!live) return
        setBranches(list)
        if (list.length === 1) setSelected(list[0].branch)
      })
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [])

  if (failed || (branches && branches.length === 0)) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-center text-muted-foreground" role="status">
        Online ordering is not available right now. To order at a table, scan the QR code on it.
      </div>
    )
  }
  if (!branches) {
    return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Loading…</div>
  }

  const current = branches.find((b) => b.branch === selected) ?? null

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col gap-4 px-4 py-8" data-testid="branch-picker">
      <header className="flex flex-col items-center gap-2 text-center">
        <UryLogo />
        <h1 className="text-xl font-semibold">Order online</h1>
        <p className="text-sm text-muted-foreground">Choose a branch, then pickup or delivery.</p>
      </header>

      <section aria-label="Branch" className="space-y-2">
        <h2 className="text-sm font-medium">Branch</h2>
        {branches.map((b) => (
          <button
            key={b.branch}
            type="button"
            aria-pressed={selected === b.branch}
            onClick={() => setSelected(b.branch)}
            className={`block w-full rounded-lg border p-4 text-start font-medium active:scale-[0.98] ${
              selected === b.branch ? 'border-primary bg-primary/5' : ''
            }`}
          >
            {b.branch}
          </button>
        ))}
      </section>

      {current && (
        <section aria-label="How would you like to order?" className="space-y-2">
          <h2 className="text-sm font-medium">How would you like to order?</h2>
          {MODES.filter((m) => current.order_types.includes(m.orderType)).map((m) => (
            <button
              key={m.mode}
              type="button"
              onClick={() => onChoose(current.branch, m.mode)}
              className="block w-full rounded-lg border p-4 text-start active:scale-[0.98]"
            >
              <span className="block font-medium">{m.label}</span>
              <span className="block text-sm text-muted-foreground">{m.hint}</span>
            </button>
          ))}
        </section>
      )}

      <div className="rounded-lg border border-dashed p-4 text-start" data-testid="dine-in-hint">
        <span className="block font-medium">Dine in</span>
        <span className="block text-sm text-muted-foreground">Scan the QR code on your table to order from it.</span>
      </div>
    </div>
  )
}

export default BranchPicker
