import { useRootStore } from '../store/root-store'
import { useServeStore, type PendingSend } from '../store/serve-store'
import { REPEAT_LIMIT_MS } from './sync-outcome'

/**
 * Keeps an unclear or refused send, and the cart it came from, across a browser reload. One entry for each
 * user, so a send is never shown to someone else. It goes when the send is settled, the user signs out, or
 * after 12 hours, whoever uses the tablet by then.
 */
const PREFIX = 'ury_serve_pending_send:'
const SWEEP_EVERY_MS = 60_000
const CART = [
  'activeOrders',
  'sentItems',
  'draftTable',
  'selectedOrderType',
  'customerSource',
  'noOfPax',
  'orderId',
  'isUpdatingOrder',
  'lastModifiedTime',
] as const

type State = ReturnType<typeof useServeStore.getState>
type Saved = Pick<State, (typeof CART)[number]> & {
  send: PendingSend
  /** Why the server did not save it; null while that is not known. */
  refused: string | null
  baseline: Omit<NonNullable<State['draftBaseline']>, 'orderComment'> | null
  /** The order note itself is only in the request, which cannot be repeated without it. */
  isNoteChanged: boolean
}

const isExpired = ({ at }: PendingSend) => !(Math.abs(Date.now() - at) <= REPEAT_LIMIT_MS)

function read(user: string): Saved | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFIX + user) ?? 'null') as Saved | null
    const isUsable = saved?.send?.request?.request_id && Array.isArray(saved.activeOrders) && !isExpired(saved.send)
    return isUsable ? saved : null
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

/** The request has the customer's id. The name and phone have no business in the storage of a shared tablet. */
function savedFrom(state: State): Saved | null {
  const send = state.pendingSend ?? state.refusedSend
  if (!send || isExpired(send)) return null
  const cart = Object.fromEntries(CART.map((key) => [key, state[key]])) as Pick<State, (typeof CART)[number]>
  const { orderComment = '', ...baseline } = state.draftBaseline ?? {}
  return {
    ...cart,
    send: { request: send.request, user: send.user, at: send.at, unclear: send.unclear },
    refused: state.pendingSend ? null : (state.refusedSend?.detail ?? ''),
    baseline: state.draftBaseline && (baseline as Saved['baseline']),
    isNoteChanged: orderComment !== (send.request.comments ?? ''),
  }
}

function restore({ send, refused, baseline, isNoteChanged, ...cart }: Saved) {
  const customer = send.request.customer
  const orderComment = send.request.comments ?? ''
  useServeStore.setState({
    ...cart,
    orderComment,
    selectedCustomer: customer ? { id: customer, name: customer, phone: '' } : null,
    draftBaseline: baseline && { ...baseline, orderComment: isNoteChanged ? '' : orderComment },
    pendingSend: refused === null ? { ...send, unclear: true } : null,
    refusedSend: refused === null ? null : { ...send, detail: refused },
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
    if (!owner || (state.pendingSend === before.pendingSend && state.refusedSend === before.refusedSend)) return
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
    if (saved) write(user, { ...saved, send: { ...saved.send, user: '' } })
  }
}
