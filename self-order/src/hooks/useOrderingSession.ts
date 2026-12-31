import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import {
  addItems,
  bootstrap,
  clearStoredContext,
  createPaymentRequest,
  getCurrentOrder,
  getMenu,
  getPaymentStatus,
  getStatus,
  getStoredContext,
  getStoredWebContext,
  getStoredWebTarget,
  openWebSession,
  requestBill,
  type CheckoutFields,
  type CustomerOrder,
  type MenuItem,
  type OrderingContext,
  type OrderStatus,
  type PaymentRequestResult,
} from '../lib/api'
import { getAvailabilityMessage, getItemAvailability } from '../lib/availability'
import { applyOrderServiceWorker } from '../sw/register'
import { clearCartLines, loadCartLines, loadOrderExtras, restoreCart, saveCartLines, saveOrderExtras, withoutLines, type StoredCartLine } from '../lib/cartStorage'
import { buildEntrySearch, MODE_TO_ORDER_TYPE, parseEntry, type PortalMode } from '../lib/entry'
import {
  cartSignature,
  clearPendingOrder,
  isPendingFromLink,
  loadPendingOrder,
  savePendingOrder,
  type KeyedLine,
} from '../lib/idempotency'
import { nav } from '../lib/nav'
import { findReceived, sessionWithReceivedOrder } from '../lib/receivedOrder'
import { DeviceReopenContext, DeviceRestartContext } from './useDeviceBootstrap'
import { useKeepSessionOpen } from './useKeepSessionOpen'
import { pageLocale, translate } from '../i18n'
import { getVerified, setVerified } from '../lib/otpSession'
import { repeatServiceMode } from '../lib/serviceModes'
import { dishesOnly, lineKey, priceLine } from '../lib/cartLine'
import { isSessionClosed, isSessionExpired, mapOrderError, statusOf, type OrderError } from '../lib/orderErrors'

// `comment`/`variant`/`addons` extend the original `{item, qty}` shape so a
// cart line can carry the per-item note the backend already accepts
// (`add_customer_items`'s `items[].comment`, see api.ts's `addItems`) plus
// the variant/add-on selections a Phase 1 product-detail screen will let
// customers pick. `variant` (an item code) and `addons` (item codes) are sent
// to `add_customer_items` as ids only; the server validates them against the
// item and prices them from the menu.
export interface CartEntry {
  item: MenuItem
  qty: number
  comment?: string
  variant?: string
  addons?: string[]
  /** Derived for display (never stored): unit price with the variant and add-ons. */
  unitPrice?: number
  /** Derived for display: short names of the chosen variant and add-ons. */
  optionNames?: string[]
  /** Derived: the line's cart key (item, variant and add-ons). */
  key?: string
}

type Cart = Record<string, CartEntry>

// Screen state machine shared by all 4 layout shells (Mobile/Tablet/
// Landscape Kiosk/Portrait Kiosk) instead of a router — deliberate per the
// plan: react-router-dom is present in package.json but unused, and a
// single hook composed by every layout is simpler than a router shared
// across layout shells that each render a completely different chrome.
export type Screen = 'menu' | 'detail' | 'cart' | 'checkout' | 'status'

/** The status screen shows an order whose reply was lost; `cart-kept`: what was added since is still in the cart. */
export type ReceivedNotice = 'received' | 'cart-kept'

/** How long "New Order" waits for the look-up of an unanswered order before it goes on. */
export const LOOKUP_TIMEOUT_MS = 5000

/** False while an online payment of this session may still go through. */
async function paymentSettled(session: string): Promise<boolean> {
  const payment = await getPaymentStatus(session)
  return !payment.status || !!payment.settled || ['Paid', 'Failed', 'Cancelled'].includes(payment.status)
}

/**
 * Owns all the stateful ordering logic shared across layouts: token
 * bootstrap, menu/order loading, cart management, order submission, and
 * bill requests. Layout components consume this hook and are responsible
 * only for rendering.
 *
 * Pass `initialContext` when the caller has already resolved a context
 * through some other bootstrap path (e.g. device-credential bootstrap for
 * a kiosk/tablet, done once in App.tsx before a layout is chosen) — this
 * skips the QR-token/session-resume bootstrap entirely and loads menu/order
 * directly against the given context, so a device only ever bootstraps once.
 */
export function useOrderingSession(initialContext?: OrderingContext) {
  const [entry] = useState(() => parseEntry(window.location.search))
  const token = entry.token
  // Portal mode: a web session opened from a link (no QR token, no device).
  // Its cart is kept in localStorage and nothing wipes it on idle.
  const [mode, setMode] = useState<PortalMode | null>(entry.mode)
  const [needsMode, setNeedsMode] = useState(false)
  // A link with no ordering code and no branch: the landing page picks one.
  const [needsBranch, setNeedsBranch] = useState(false)
  const cartReady = useRef(false)
  const submitLock = useRef(false)
  const restartDevice = useContext(DeviceRestartContext)
  const reopenDevice = useContext(DeviceReopenContext)
  const handedOver = useRef(false)
  // An online payment was started here and its outcome is not known.
  const paymentOpen = useRef(false)
  // The guest has left with something unfinished: the next touch may be someone else's.
  const [unfinished, setUnfinished] = useState(false)
  const [closed, setClosed] = useState(false)
  const [orderError, setOrderError] = useState<OrderError | null>(null)
  const [context, setContext] = useState<OrderingContext | null>(null)
  const [menu, setMenu] = useState<MenuItem[]>([])
  const [order, setOrder] = useState<CustomerOrder | null>(null)
  const [orderStatus, setOrderStatus] = useState<OrderStatus | null>(null)
  const [cart, setCart] = useState<Cart>({})
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [billRequested, setBillRequested] = useState(false)
  const [paymentRequest, setPaymentRequest] = useState<PaymentRequestResult | null>(null)
  const [payingOnline, setPayingOnline] = useState(false)
  const [screen, setScreen] = useState<Screen>('menu')
  const [receivedNotice, setReceivedNotice] = useState<ReceivedNotice | null>(null)
  // The item a `detail` screen should render for — set by goToDetail,
  // cleared whenever navigation leaves `detail` so a stale item never
  // lingers into the next detail visit.
  const [detailItemCode, setDetailItemCode] = useState<string | null>(null)

  const loadOrder = useCallback(async (session: string) => {
    const current = await getCurrentOrder(session)
    const extras = current.charges_total == null ? loadOrderExtras(session, current.invoice) : null
    setOrder(extras ? { ...current, charges: extras.charges, charges_total: extras.charges_total, min_total: extras.min_total } : current)
    return current
  }, [])

  /** The server has the order: nothing is unanswered any more. */
  const acceptOrder = useCallback((ctx: OrderingContext, placed: CustomerOrder) => {
    clearPendingOrder(ctx.session)
    setOrder(placed)
    if (ctx.source === 'Web' && placed.invoice) {
      saveOrderExtras(ctx.session, {
        invoice: placed.invoice,
        charges: placed.charges,
        charges_total: placed.charges_total,
        min_total: placed.min_total,
      })
    }
  }, [])

  /** Show an order that arrived although its reply was lost. Only what is not in it stays in the cart. */
  const showReceived = useCallback(
    (ctx: OrderingContext, received: { order: CustomerOrder; lines: KeyedLine[] }, currentCart: Cart) => {
      const left = withoutLines(currentCart, received.lines)
      acceptOrder(ctx, received.order)
      setCart(left)
      setReceivedNotice(Object.keys(left).length > 0 ? 'cart-kept' : 'received')
      setScreen('status')
      getStatus(ctx.session).then(setOrderStatus).catch(() => undefined)
    },
    [acceptOrder],
  )

  /**
   * A new session for the same guest in place of one that expired, opened the
   * way that one was. Null when this page cannot open one.
   */
  const openAgain = useCallback(
    async (expired: OrderingContext): Promise<OrderingContext | null> => {
      let next: OrderingContext
      if (initialContext) {
        if (!reopenDevice) return null
        next = await reopenDevice()
      } else if (token) {
        next = await bootstrap(token)
      } else {
        const target = getStoredWebTarget() ?? entry.target
        if (expired.source !== 'Web' || !target) return null
        const delivery = MODE_TO_ORDER_TYPE.delivery
        next = await openWebSession(target, expired.order_type === delivery ? delivery : MODE_TO_ORDER_TYPE.takeaway)
      }
      await repeatServiceMode(expired.session, next.session)
      const verified = getVerified(expired.session)
      if (verified) setVerified(next.session, verified)
      clearPendingOrder(expired.session)
      return next
    },
    [initialContext, reopenDevice, token, entry],
  )

  const init = useCallback(async (modeOverride?: PortalMode | null) => {
    setLoading(true)
    setNeedsMode(false)
    try {
      let ctx: OrderingContext
      const portalMode = modeOverride ?? mode
      if (initialContext) {
        ctx = initialContext
      } else if (token) {
        // A reload with an unanswered order keeps its session: a new one could
        // not tell whether that order arrived.
        const stored = getStoredContext()
        if (stored && isPendingFromLink(stored.session, token)) {
          try {
            await getMenu(stored.session)
            ctx = stored
          } catch (err) {
            if (statusOf(err) !== 403) throw err
            // That session has ended.
            clearPendingOrder(stored.session)
            ctx = await bootstrap(token)
          }
        } else {
          ctx = await bootstrap(token)
        }
      } else if (entry.target && !portalMode) {
        // A branch link without a mode: let the customer choose.
        setNeedsMode(true)
        setLoading(false)
        return
      } else if (entry.target && portalMode) {
        const orderType = MODE_TO_ORDER_TYPE[portalMode]
        const same = getStoredWebContext(entry.target, orderType)
        // Pickup or delivery (or the branch) was changed after an order had no
        // answer: if that order arrived, show it instead of starting another.
        const other = same ? null : await sessionWithReceivedOrder(['Web'])
        if (other) {
          const placedMode = other.order_type === MODE_TO_ORDER_TYPE.delivery ? 'delivery' : 'takeaway'
          setMode(placedMode)
          nav.replaceSearch(buildEntrySearch({ mode: placedMode, target: getStoredWebTarget() ?? entry.target }))
        }
        ctx = same ?? other ?? (await openWebSession(entry.target, orderType))
      } else {
        const storedContext = getStoredContext()
        if (storedContext) {
          // No fresh token in the URL (e.g. a bookmarked/refreshed page)
          // — reuse the full context saved at bootstrap time, not just
          // the session token, so capabilities/table/layout survive a
          // refresh too. The backend still rejects the session once it
          // actually expires.
          ctx = storedContext
        } else {
          setNeedsBranch(true)
          setLoading(false)
          return
        }
      }
      setContext(ctx)
      let earlier: Awaited<ReturnType<typeof findReceived>> = null
      const menuResponse = await getMenu(ctx.session).catch(async (err) => {
        // A web page opened again after a while: go on with the same cart, less
        // what an unanswered order already has. The status page stays with its order.
        if (ctx.source !== 'Web' || entry.view === 'status' || !isSessionExpired(err)) throw err
        earlier = await findReceived(ctx.session)
        const next = await openAgain(ctx)
        if (!next) throw err
        saveCartLines(next.session, loadCartLines(ctx.session))
        clearCartLines(ctx.session)
        ctx = next
        setContext(next)
        return getMenu(next.session)
      })
      const available = menuResponse.items.filter((item) => !item.disabled)
      setMenu(available)
      let restored: Cart = {}
      if (ctx.source === 'Web') {
        restored = restoreCart(loadCartLines(ctx.session), available)
        setCart(restored)
        cartReady.current = true
      }
      if (earlier) {
        showReceived(ctx, earlier, restored)
        return
      }
      const pending = loadPendingOrder(ctx.session)
      // A device whose page was loaded again finds an order it did not take
      // since: whoever is there now has to say that it is theirs.
      if (pending && initialContext) setUnfinished(true)
      if (pending) {
        const received = await findReceived(ctx.session)
        if (received) {
          showReceived(ctx, received, restored)
          return
        }
        // It did not arrive: only the portal keeps its cart, so give the rest theirs back.
        if (ctx.source !== 'Web') setCart(restoreCart(pending.sends[pending.sends.length - 1] as StoredCartLine[], available))
      }
      const current = await loadOrder(ctx.session)
      if (initialContext && current.invoice) {
        setUnfinished(true)
        // The page forgot a payment that was started: go on asking about it.
        paymentOpen.current = !(await paymentSettled(ctx.session).catch(() => false))
      }
      if (ctx.source === 'Web' && entry.view === 'status') setScreen('status')
    } catch (err) {
      if (isSessionClosed(err)) return setClosed(true)
      setError(err instanceof Error ? err.message : 'Unable to load the menu. Please rescan the QR code.')
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialContext, token, mode, entry])

  useEffect(() => {
    init()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Opt-in per ordering profile; off also removes a worker registered earlier.
  const offlineMenu = context ? context.capabilities?.offline_menu_enabled === true : null
  useEffect(() => {
    if (offlineMenu !== null) applyOrderServiceWorker(offlineMenu)
  }, [offlineMenu])

  useKeepSessionOpen(context)

  const isPortal = context ? context.source === 'Web' : needsMode || (!token && !!entry.target)

  // Keep a portal cart across reloads (localStorage, per session).
  useEffect(() => {
    if (!context || context.source !== 'Web' || !cartReady.current) return
    saveCartLines(
      context.session,
      Object.values(cart).map((e) => ({
        item: e.item.item,
        qty: e.qty,
        comment: e.comment,
        variant: e.variant,
        addons: e.addons,
      })),
    )
  }, [cart, context])

  /** Pick pickup or delivery on a branch link that came without a mode. */
  function chooseMode(next: PortalMode) {
    nav.replaceSearch(buildEntrySearch({ mode: next, target: entry.target }))
    setMode(next)
    init(next)
  }

  /**
   * Before a new session replaces this one: ask about an order that had no
   * answer. When it did not arrive, the server closes the session, so it cannot
   * be placed there later. When it did, true is returned and the order is shown,
   * so the guest does not place it again. Without an answer from the server the
   * caller goes on.
   */
  const settleUnanswered = useCallback(
    async (ctx: OrderingContext): Promise<boolean> => {
      setLoading(true)
      const giveUp = new Promise<null>((resolve) => setTimeout(resolve, LOOKUP_TIMEOUT_MS, null))
      const received = await Promise.race([findReceived(ctx.session, true).catch(() => null), giveUp])
      if (!received) return false
      setError(null)
      showReceived(ctx, received, {})
      setLoading(false)
      return true
    },
    [showReceived],
  )

  /**
   * This guest is done (New Order, Done or the idle timeout, all through
   * `resetSession`): forget the
   * session, its cart and its unanswered order, so nothing reaches the next one.
   *
   * On a device (`initialContext`) the next guest then gets a session of their
   * own: never the context this page was opened with, whose order would be shown
   * to them and take their items. A reload in the middle of an order does not
   * come through here, so its session and unanswered order stay in
   * sessionStorage and are found again (see `unansweredSession`).
   *
   * For QR/link-based sessions there is no device credential: `init` opens a
   * session from the token in the URL, or asks for a branch.
   */
  const startOver = useCallback(() => {
    if (context) clearPendingOrder(context.session)
    if (initialContext) {
      handedOver.current = true
      clearPendingOrder(initialContext.session)
      clearStoredContext()
      restartDevice()
      return
    }
    setReceivedNotice(null)
    if (context?.source === 'Web') clearCartLines(context.session)
    cartReady.current = false
    clearStoredContext()
    setCart({})
    setOrder(null)
    setOrderStatus(null)
    setBillRequested(false)
    setPaymentRequest(null)
    paymentOpen.current = false
    setUnfinished(false)
    setClosed(false)
    setPayingOnline(false)
    setSubmitting(false)
    setError(null)
    setContext(null)
    setMenu([])
    setScreen('menu')
    setDetailItemCode(null)
    init()
  }, [init, context, initialContext, restartDevice])

  /**
   * True when nothing of this guest is still on its way: a sent order without
   * an answer, or an online payment not yet paid, failed or cancelled. Asked
   * before an idle page is cleared; no answer counts as not settled.
   */
  const allSettled = useCallback(async (ctx: OrderingContext): Promise<boolean> => {
    const ask = async () => {
      if (loadPendingOrder(ctx.session)) await findReceived(ctx.session, true)
      if (!paymentOpen.current) return true
      // This request does not extend the session, so an unfinished payment
      // holds the page no longer than the session lasts on the server.
      return paymentSettled(ctx.session)
    }
    const giveUp = new Promise<boolean>((resolve) => setTimeout(resolve, LOOKUP_TIMEOUT_MS, false))
    // 403: the session was closed or has expired, so the server takes nothing more on it.
    return Promise.race([ask().catch((err) => statusOf(err) === 403), giveUp])
  }, [])

  /**
   * `idle`: nobody touched the page; it stays while something is unfinished.
   * `another`: a guest who finds such a page says it is not theirs, so the order
   * on it is looked up but never shown to them.
   */
  const resetSession = useCallback(
    ({ idle = false, another = false }: { idle?: boolean; another?: boolean } = {}) => {
      // An idle timer of the guest before must not end the next guest's session.
      if (handedOver.current) return
      const ctx = context ?? initialContext
      if (!ctx || !(loadPendingOrder(ctx.session) || (idle && paymentOpen.current))) return startOver()
      handedOver.current = true
      if (idle || another) {
        setLoading(true)
        allSettled(ctx).then((settled) => {
          handedOver.current = false
          if (settled || another) return startOver()
          setUnfinished(true)
          setLoading(false)
        })
        return
      }
      settleUnanswered(ctx).then((shown) => {
        handedOver.current = false
        if (!shown) startOver()
      })
    },
    [context, initialContext, settleUnanswered, allSettled, startOver],
  )

  /**
   * Add one of `item` with these options. Lines are keyed by item, variant and
   * add-ons, so the same dish with other options is a line of its own.
   */
  function addToCart(
    item: MenuItem,
    options?: { comment?: string; variant?: string; addons?: string[] },
  ) {
    const variant = options?.variant || undefined
    const addons = options?.addons && options.addons.length > 0 ? options.addons : undefined
    const key = lineKey(item.item, variant, addons)
    setCart((prev) => {
      const existing = prev[key]
      return {
        ...prev,
        [key]: {
          item,
          qty: (existing?.qty ?? 0) + 1,
          comment: options?.comment ?? existing?.comment,
          variant,
          addons,
        },
      }
    })
  }

  /** Branch picked on the landing page: continue with the normal portal link. */
  function chooseBranch(branch: string, next: PortalMode) {
    nav.load(`${window.location.pathname}${buildEntrySearch({ mode: next, target: branch })}`)
  }

  // --- screen navigation -----------------------------------------------
  function goToMenu() {
    setReceivedNotice(null)
    setDetailItemCode(null)
    setScreen('menu')
  }

  function goToDetail(itemCode: string) {
    setDetailItemCode(itemCode)
    setScreen('detail')
  }

  /** Replace the cart with these entries (reorder from the account screens). */
  function fillCart(entries: Cart) {
    setCart(entries)
  }

  function goToCart() {
    setScreen('cart')
  }

  function goToCheckout() {
    setScreen('checkout')
    refreshOrder()
  }

  /** The placed order and what is due on it, as the server has them now. */
  function refreshOrder() {
    if (!context || !order?.invoice) return
    getCurrentOrder(context.session)
      // An order sent in the meantime has brought a newer answer.
      .then((latest) => setOrder((shown) => (shown === order ? { ...order, ...latest } : shown)))
      .catch(() => undefined)
  }

  // Order status (session_status/invoice/billed/submitted/open_requests) is
  // fetched from the real `get_order_status` endpoint rather than derived
  // from `CustomerOrder` — `open_requests` (service requests) has no
  // equivalent on `CustomerOrder` and can't be reconstructed client-side.
  const loadStatus = useCallback(async () => {
    if (!context) return
    try {
      const latest = await getStatus(context.session)
      setOrderStatus(latest)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load order status.')
    }
  }, [context])

  function goToStatus() {
    setScreen('status')
    loadStatus()
  }

  /**
   * Take one off a cart line. `key` is a line key (see lineKey); an item code
   * from a menu card takes one off that item's plain line, or its last line.
   */
  function decrementCart(key: string) {
    setCart((prev) => {
      const lineId =
        key in prev ? key : [...Object.keys(prev)].reverse().find((k) => prev[k].item.item === key)
      const existing = lineId ? prev[lineId] : undefined
      if (!lineId || !existing) return prev
      if (existing.qty <= 1) {
        const rest = { ...prev }
        delete rest[lineId]
        return rest
      }
      return { ...prev, [lineId]: { ...existing, qty: existing.qty - 1 } }
    })
  }

  // Dishes for the menu grid; the full list still prices variants and add-ons.
  const dishes = dishesOnly(menu)
  const cartItems: CartEntry[] = Object.entries(cart).map(([key, entry]) => ({ ...entry, key, ...priceLine(entry, menu) }))
  const cartCount = cartItems.reduce((sum, entry) => sum + entry.qty, 0)
  const cartTotal = cartItems.reduce((sum, entry) => sum + entry.qty * (entry.unitPrice ?? entry.item.rate), 0)

  // Returns whether the order actually reached the backend, so callers can
  // gate post-submit navigation (e.g. to the status screen) on real success
  // instead of on the promise merely settling — this function intentionally
  // never rethrows (errors are surfaced via `error` state for the checkout
  // screen to render inline), so a caller doing `submitCart().then(...)`
  // without checking this return value would navigate to "Order confirmed"
  // even when submission failed.
  async function submitCart(fields?: CheckoutFields): Promise<boolean> {
    if (!context || cartItems.length === 0) return false
    // A ref, not `submitting`: a second tap in the same frame still sees the
    // old state, but never the old ref.
    if (submitLock.current) return false
    submitLock.current = true
    const portal = context.source === 'Web'
    setSubmitting(true)
    setError(null)
    setOrderError(null)
    setReceivedNotice(null)
    const payload = cartItems.map((entry) => ({
      item: entry.item.item,
      qty: entry.qty,
      comment: entry.comment,
      // Ids only; the server prices and validates them.
      ...(entry.variant ? { variant: entry.variant } : {}),
      ...(entry.addons && entry.addons.length > 0 ? { addons: entry.addons } : {}),
    }))
    /** True when the sent order is exactly this cart, so the tap has succeeded. */
    const settle = (received: { order: CustomerOrder; lines: KeyedLine[] }): boolean => {
      if (received.order.session_expired || cartSignature(received.lines) !== cartSignature(payload)) {
        showReceived(context, received, cart)
        return false
      }
      acceptOrder(context, received.order)
      setCart({})
      if (portal) clearCartLines(context.session)
      return true
    }
    try {
      // An earlier send had no answer. Look for that order before sending again.
      const earlier = await findReceived(context.session)
      if (earlier) return settle(earlier)

      // Live (skipCache) re-check right before order-confirmation — the
      // display-only availability cache used while browsing the menu
      // (MenuGrid, ~30s TTL) is too stale to trust at submit time. Mirrors
      // ProductDialog.handleAddToOrder()'s pre-submit check in the main POS
      // app (pos frontend, ProductDialog.tsx) against the same
      // getItemAvailability(..., { skipCache: true }) contract documented
      // in lib/availability.ts.
      // Portal guests cannot call the staff availability endpoint; the order
      // call itself is the authority for them.
      if (!portal && context.branch && context.company) {
        for (const entry of cartItems) {
          // A guest QR session cannot call the staff endpoint either (403):
          // an unavailable check is not a refusal, the order call decides.
          const availability = await getItemAvailability(
            { item_code: entry.item.item, branch: context.branch, company: context.company },
            { skipCache: true },
          ).catch(() => null)
          if (availability && !availability.sellable) {
            setError(`${entry.item.item_name}: ${getAvailabilityMessage(availability.reason_code)}`)
            return false
          }
        }
      }

      // Every order carries an idempotency key, kept until the server has the
      // order. The next round after that gets a new one.
      const idempotencyKey = savePendingOrder(context.session, payload, token)
      try {
        const updated = await addItems(context.session, payload, { idempotencyKey, ...(portal ? { fields } : {}) })
        return settle({ order: updated, lines: payload })
      } catch (err) {
        const received = await findReceived(context.session).catch(() => null)
        if (received) return settle(received)
        throw err
      }
    } catch (failure) {
      let err = failure
      if (isSessionClosed(failure)) {
        setClosed(true)
        return false
      }
      if (isSessionExpired(failure)) {
        // The order was refused, so it is nowhere yet. Take a new session and
        // let the guest send the same cart again.
        try {
          const next = await openAgain(context)
          if (next) {
            if (portal) clearCartLines(context.session)
            setContext(next)
            setOrder(null)
            setOrderStatus(null)
            setBillRequested(false)
            setPaymentRequest(null)
            const message = translate(pageLocale(), 'ordering.error.sessionRenewed')
            if (portal) setOrderError({ kind: 'session-expired', message, retryable: true })
            setError(message)
            return false
          }
        } catch (reopenFailure) {
          err = reopenFailure
        }
      }
      if (portal) {
        const mapped = mapOrderError(err)
        setOrderError(mapped)
        setError(mapped.message)
      } else {
        setError(err instanceof Error ? err.message : mapOrderError(err).message)
      }
      return false
    } finally {
      submitLock.current = false
      setSubmitting(false)
    }
  }

  /**
   * "Order again" on the status page: forget the finished session so the page
   * opens a new one, with a full page load like the status page itself.
   */
  async function startNewOrder() {
    if (context && loadPendingOrder(context.session) && (await settleUnanswered(context))) return
    if (context) clearPendingOrder(context.session)
    if (context?.source === 'Web') clearCartLines(context.session)
    clearStoredContext()
    nav.load(`${window.location.pathname}${buildEntrySearch({ mode, target: entry.target })}`)
  }

  /**
   * After a portal order: a full page load of the status view (an app web
   * view needs a real navigation, not a client-side route change). The
   * session and the placed order survive the load in sessionStorage.
   */
  function goToStatusPage() {
    nav.load(`${window.location.pathname}${buildEntrySearch({ mode, target: entry.target }, 'status')}`)
  }

  async function handleRequestBill() {
    if (!context) return
    try {
      await requestBill(context.session)
      setBillRequested(true)
    } catch (err) {
      if (isSessionClosed(err)) return setClosed(true)
      setError(err instanceof Error ? err.message : 'Could not request the bill. Please ask staff for help.')
    }
  }

  async function payOnline() {
    if (!context) return
    setPayingOnline(true)
    setError(null)
    paymentOpen.current = true
    try {
      const result = await createPaymentRequest(context.session)
      setPaymentRequest(result)
      if (result.payment_url) {
        window.location.href = result.payment_url
      }
    } catch (err) {
      // Refused: no payment was started. Without an answer it may have been.
      if (statusOf(err)) paymentOpen.current = false
      if (isSessionClosed(err)) return setClosed(true)
      // Includes the graceful "online payment isn't set up yet" case from
      // the backend — surfaced as a normal error message, not a crash.
      setError(err instanceof Error ? err.message : 'Could not start online payment. Please pay at the counter.')
    } finally {
      setPayingOnline(false)
    }
  }

  return {
    context,
    menu: dishes,
    /** Every menu item, options included, for pricing and reorders. */
    fullMenu: menu,
    order,
    orderStatus,
    cart,
    loading,
    submitting,
    error,
    billRequested,
    paymentRequest,
    payingOnline,
    addToCart,
    decrementCart,
    submitCart,
    handleRequestBill,
    payOnline,
    resetSession,
    /** An idle page kept an order that is not finished: ask whose it is before anything is added. */
    unfinished,
    continueUnfinished: () => setUnfinished(false),
    /** The order was closed by the restaurant: only a new one can follow. */
    closed,
    paymentStarted: paymentOpen.current,
    isPortal,
    orderError,
    receivedNotice,
    goToStatusPage,
    startNewOrder,
    needsMode,
    needsBranch,
    chooseBranch,
    entry,
    chooseMode,
    cartItems,
    cartCount,
    cartTotal,
    // Screen state machine
    screen,
    setScreen,
    detailItemCode,
    goToMenu,
    goToDetail,
    goToCart,
    fillCart,
    goToCheckout,
    refreshOrder,
    goToStatus,
  }
}
