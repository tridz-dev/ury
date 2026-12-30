import { useEffect, useRef, useState } from 'react'
import { buildBoard, CallTracker, type BoardOrder } from './boardModel'
import { playChime } from './chime'

export interface CounterBoardProps {
  /** Loads the branch's collect orders (COUNTER + PICKUP in store). */
  loadOrders: () => Promise<BoardOrder[]>
  pollMs?: number
  now?: () => number
  announce?: (orderNumbers: string[]) => void
  title?: string
}

function defaultAnnounce(): void {
  playChime()
}

/** High-contrast customer-facing board: Preparing / Ready by number, plus "Ask at counter". */
export function CounterBoard({
  loadOrders,
  pollMs = 5000,
  now = Date.now,
  announce = defaultAnnounce,
  title = 'Order status',
}: CounterBoardProps) {
  const [orders, setOrders] = useState<BoardOrder[]>([])
  const [highlight, setHighlight] = useState<string[]>([])
  const [offline, setOffline] = useState(false)
  const tracker = useRef(new CallTracker())

  useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const next = await loadOrders()
        if (!alive) return
        setOffline(false)
        setOrders(next)
        const due = tracker.current.due(next, now())
        setHighlight(due)
        if (due.length) announce(due)
      } catch {
        if (alive) setOffline(true)
      }
    }
    void tick()
    const id = setInterval(() => void tick(), pollMs)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [loadOrders, pollMs, now, announce])

  const view = buildBoard(orders, now())
  return (
    <main className="min-h-screen bg-black p-6 text-white" aria-label={title}>
      {offline && (
        <p role="status" className="mb-4 text-2xl text-yellow-300">
          Reconnecting...
        </p>
      )}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Column heading="Preparing" numbers={view.preparing} highlight={[]} />
        <Column heading="Ready" numbers={view.ready} highlight={highlight} live />
      </div>
      {view.askAtCounter.length > 0 && (
        <Column heading="Ask at counter" numbers={view.askAtCounter} highlight={[]} />
      )}
    </main>
  )
}

function Column({
  heading,
  numbers,
  highlight,
  live,
}: {
  heading: string
  numbers: string[]
  highlight: string[]
  live?: boolean
}) {
  return (
    <section aria-label={heading} aria-live={live ? 'assertive' : undefined} className="mt-4">
      <h2 className="mb-4 border-b-4 border-white pb-2 text-5xl font-bold">{heading}</h2>
      <ul className="flex flex-wrap gap-4">
        {numbers.map((n) => (
          <li
            key={n}
            data-called={highlight.includes(n) || undefined}
            className={
              highlight.includes(n)
                ? 'rounded bg-yellow-300 px-4 py-2 text-6xl font-black text-black'
                : 'px-4 py-2 text-6xl font-black'
            }
          >
            {n}
          </li>
        ))}
      </ul>
    </section>
  )
}

export default CounterBoard
