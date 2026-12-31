import { useRootStore } from '../store/root-store'
import { useServeStore, type PendingSend } from '../store/serve-store'

/**
 * Keeps an unclear send, and the cart it came from, across a browser reload. One entry for each user, so a
 * send is never shown to someone else. It goes when the send is settled or the user signs out.
 */
const PREFIX = 'ury_serve_pending_send:'
const CART = [
  'activeOrders',
  'sentItems',
  'draftBaseline',
  'draftTable',
  'selectedOrderType',
  'selectedCustomer',
  'customerSource',
  'noOfPax',
  'orderComment',
  'orderId',
  'isUpdatingOrder',
  'lastModifiedTime',
] as const

type State = ReturnType<typeof useServeStore.getState>
type Saved = Pick<State, (typeof CART)[number]> & { pendingSend: PendingSend }

function read(user: string): Saved | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFIX + user) ?? 'null') as Saved | null
    return saved?.pendingSend?.request?.request_id && Array.isArray(saved.activeOrders) ? saved : null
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

function savedFrom(state: State, pendingSend: PendingSend): Saved {
  const cart = Object.fromEntries(CART.map((key) => [key, state[key]])) as Omit<Saved, 'pendingSend'>
  // The request has the customer's id; a phone number has no business in the storage of a tablet.
  const selectedCustomer = state.selectedCustomer && { ...state.selectedCustomer, phone: '' }
  return { ...cart, selectedCustomer, pendingSend }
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
    if (saved) useServeStore.setState({ ...saved, pendingSend: { ...saved.pendingSend, unclear: true } })
    owner = user
  }

  const stopServe = useServeStore.subscribe((state, before) => {
    if (!owner || state.pendingSend === before.pendingSend) return
    write(owner, state.pendingSend && savedFrom(state, state.pendingSend))
  })
  const stopRoot = useRootStore.subscribe((state) => signedIn(state.user?.name))
  signedIn(useRootStore.getState().user?.name)
  return () => {
    stopServe()
    stopRoot()
  }
}

/** A new login does not repeat a send of an earlier one, also not for the same person. */
export function endPendingSendsOfThisLogin() {
  const state = useServeStore.getState()
  if (state.pendingSend) state.setPendingSend({ ...state.pendingSend, user: '' })
  try {
    for (const key of Object.keys(localStorage).filter((name) => name.startsWith(PREFIX))) {
      const user = key.slice(PREFIX.length)
      const saved = read(user)
      if (saved) write(user, { ...saved, pendingSend: { ...saved.pendingSend, user: '' } })
    }
  } catch {
    // No storage, nothing kept.
  }
}
