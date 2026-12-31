import { useRootStore } from '../store/root-store'
import { useServeStore, type PendingSend } from '../store/serve-store'
import { REPEAT_LIMIT_MS, sendDestination } from './sync-outcome'

/**
 * Keeps a cart that is not safely with the server across a browser reload: dishes that were typed and not sent,
 * and a send that is unclear or refused. One entry for each user, so it is never shown to someone else. It goes
 * when the order is sent, discarded or reloaded, the user signs out, or 12 hours after its last change, whoever
 * uses the tablet by then.
 */
const PREFIX = 'ury_serve_pending_send:'
const SWEEP_EVERY_MS = 60_000
const CART = [
  'activeOrders',
  'sentItems',
  'selectedOrderType',
  'customerSource',
  'noOfPax',
  'orderId',
  'isUpdatingOrder',
  'lastModifiedTime',
] as const

type State = ReturnType<typeof useServeStore.getState>
type Saved = Pick<State, (typeof CART)[number]> & {
  /** The last change, or the send. */
  at: number
  /** The table, `takeaway` or `delivery` these dishes belong to. */
  destination: string
  /** Null for dishes that were never sent. */
  send: PendingSend | null
  /** Why the server did not save it; null when it did not say so. */
  refused: string | null
  customer: string | null
  /** The order note; left out when it is the one in the request. */
  note?: string
  /** `orderComment` is left out when it is the note above. */
  baseline: (Omit<NonNullable<State['draftBaseline']>, 'orderComment'> & { orderComment?: string }) | null
}

/** A change to one of these is saved. */
const WATCHED = [...CART, 'orderComment', 'selectedCustomer', 'draftBaseline', 'pendingSend', 'refusedSend'] as const

const isExpired = ({ at }: { at: number }) => !(Math.abs(Date.now() - at) <= REPEAT_LIMIT_MS)

function read(user: string): Saved | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFIX + user) ?? 'null') as Saved | null
    return saved?.destination && Array.isArray(saved.activeOrders) && !isExpired(saved) ? saved : null
  } catch {
    return null
  }
}

function write(user: string, saved: Saved | null) {
  try {
    if (saved) localStorage.setItem(PREFIX + user, JSON.stringify(saved))
    else localStorage.removeItem(PREFIX + user)
  } catch {
    // Without storage the send is still kept until the page is reloaded.
  }
}

/** The users with an entry on this tablet. */
function savedUsers(): string[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length))
  } catch {
    return []
  }
}

/** Removes what is too old or unreadable, of every user. */
function sweep() {
  for (const user of savedUsers()) if (!read(user)) write(user, null)
}

/** The customer's id is enough. The name and phone have no business in the storage of a shared tablet. */
function savedFrom(state: State): Saved | null {
  const send = state.pendingSend ?? state.refusedSend
  const destination = send ? sendDestination(send.request) : state.getDraftDestination()
  const at = state.pendingSend?.at ?? Date.now()
  if (!destination || isExpired({ at })) return null
  const cart = Object.fromEntries(CART.map((key) => [key, state[key]])) as Pick<State, (typeof CART)[number]>
  const { orderComment, draftBaseline } = state
  return {
    ...cart,
    at,
    destination,
    send: send && { request: send.request, user: send.user, at: send.at, unclear: send.unclear },
    refused: state.pendingSend ? null : (state.refusedSend?.detail ?? null),
    customer: state.selectedCustomer?.id ?? null,
    note: orderComment === (send?.request.comments ?? '') ? undefined : orderComment,
    baseline: draftBaseline && {
      ...draftBaseline,
      orderComment: draftBaseline.orderComment === orderComment ? undefined : draftBaseline.orderComment,
    },
  }
}

function restore({ at: _at, destination, send, refused, customer, note, baseline, ...cart }: Saved) {
  const orderComment = note ?? send?.request.comments ?? ''
  useServeStore.setState({
    ...cart,
    draftTable: destination,
    orderComment,
    selectedCustomer: customer ? { id: customer, name: customer, phone: '' } : null,
    draftBaseline: baseline && { ...baseline, orderComment: baseline.orderComment ?? orderComment },
    pendingSend: send && refused === null ? { ...send, unclear: true } : null,
    refusedSend: send && refused !== null ? { ...send, detail: refused } : null,
  })
}

/** Call once, before the first render. Returns a function that stops it. */
export function startPendingSendStorage(): () => void {
  let owner: string | null = null

  const signedIn = (user: string | undefined) => {
    if (!user || user === owner) return
    const previous = owner
    // Without an owner the change below leaves the entry of the previous user alone.
    owner = null
    if (previous) useServeStore.getState().discardDraft()
    const saved = read(user)
    if (saved) restore(saved)
    owner = user
  }

  sweep()
  const timer = setInterval(sweep, SWEEP_EVERY_MS)
  const stopServe = useServeStore.subscribe((state, before) => {
    if (!owner || WATCHED.every((key) => state[key] === before[key])) return
    write(owner, savedFrom(state))
  })
  const stopRoot = useRootStore.subscribe((state) => signedIn(state.user?.name))
  signedIn(useRootStore.getState().user?.name)
  return () => {
    clearInterval(timer)
    stopServe()
    stopRoot()
  }
}

/** A new login does not repeat a send of an earlier one, also not for the same person. */
export function endPendingSendsOfThisLogin() {
  const state = useServeStore.getState()
  if (state.pendingSend) state.setPendingSend({ ...state.pendingSend, user: '' })
  for (const user of savedUsers()) {
    const saved = read(user)
    if (saved?.send) write(user, { ...saved, send: { ...saved.send, user: '' } })
  }
}
