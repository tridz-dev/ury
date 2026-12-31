import type { KeyedLine } from './idempotency'
import { call } from '@ury/core'
import { clearVerified } from './otpSession'
import type { ImageVariants } from './imageConfig'
import type { CheckoutConfig } from './checkoutQuote'

const M = 'ury.ury.api.self_ordering'

export interface OrderingCapabilities {
  product_detail_enabled: boolean
  show_item_images: boolean
  show_item_descriptions: boolean
  item_notes_enabled: boolean
  request_bill_enabled: boolean
  customer_payment_enabled: boolean
  payment_link_enabled: boolean
  pay_at_counter_enabled: boolean
  add_to_running_table_enabled: boolean
  /** Flagship menu home (rails, search sheet, item sheet, cart peek); on unless the server sends false. */
  flagship_menu?: boolean
  /** Keep the menu and images on the guest's device with a service worker; off unless the server sends true. */
  offline_menu_enabled?: boolean
}

export type OrderingLayout = 'Mobile' | 'Tablet' | 'Landscape Kiosk' | 'Portrait Kiosk'

export interface OrderingContext {
  session: string
  source: string
  /** Branch for the ordering profile. Used for menu, availability and order calls. */
  branch: string
  /** @deprecated alias of branch */
  restaurant?: string
  /** Company for the V3-44 availability display check (get_item_availability
   * requires branch+company). Sourced server-side from the ordering profile's
   * branch -> company lookup — see self_ordering.py's `_ordering_context_response`. */
  company: string
  /** Currency the order is billed in. Absent on older servers: amounts are then shown without one. */
  currency?: string | null
  table: string | null
  /** Dine In, Take Away or Delivery. Absent on older servers. */
  order_type?: string
  layout: OrderingLayout
  capabilities: OrderingCapabilities
  /** Per-profile idle timeout (defaults to 30 server-side) — used to configure
   * idle-reset timers instead of hardcoding a value. */
  session_idle_timeout_minutes: number
  /** Kiosks and tablets only: seconds without a touch before the page starts over. */
  idle_timeout_seconds?: number
  /** From the server's context extras hook; absent when no app registers one. */
  portal?: PortalExtras
}

/**
 * What an installed app may add to the ordering context, through the
 * `self_ordering_context_extras` hook (ury/hooks.py):
 * `extras(session, profile) -> dict | None`, sent here as given.
 *
 * Phone verification, account pages, menu facts, online payment, the checkout
 * quote and member lookup are not part of URY. Each one shows only when the
 * hook names the methods that serve it: `otp`, `otp.account`, `menu_facts`,
 * `payment.endpoints`, `checkout.endpoints`, `member`. Names are dotted
 * whitelisted methods, without `/api/method/`. There are no default names.
 */
export interface PortalExtras {
  /** Delivery areas the checkout offers in a select; free text when empty or
   * absent. `name` is sent back as `area`; `fee` is what the order will charge. */
  delivery_areas?: { name: string; label?: string; fee?: number }[]
  /** Digits only, e.g. "966", used to complete a national phone number. */
  default_dial_code?: string
  /** Flat delivery fee and minimum order total, as the server will apply them. */
  delivery_fee?: number | null
  min_total?: number | null
  currency?: string | null
  /** Optional phone verification; absent when the server does not offer it. */
  otp?: PortalOtp
  /** GET method with descriptions, facts and real order counts for this session's menu; absent: plain menu. */
  menu_facts?: string | null
  /** Online payment (payments.v1); absent when it is off or not configured. */
  payment?: PortalPayment | null
  /** Checkout quote and limits; absent: menu-price preview only. */
  checkout?: CheckoutConfig | null
  /** Member lookup on a kiosk; absent: the kiosk has no member step. */
  member?: MemberLookup | null
}

/**
 * Member lookup. Both methods are POST and are called with the enrolled device's
 * `X-Device-Id` and `X-Device-Credential` headers. An error is `{error: {code, message}}`.
 */
export interface MemberLookup {
  /** Gets `{phone, otp}`, `{card_token}` or `{phone_token}`; returns `{member_ref, display_name, tier?, phone_masked?}`. */
  identify: string
  /** Gets `{phone}` and sends a code; absent: no lookup by phone. */
  otp_request?: string | null
  /** Text before the token in a member card QR and in a "my phone" QR; both absent: no lookup by QR. */
  card_qr_prefix?: string | null
  phone_qr_prefix?: string | null
}

/** Online payment step. Endpoint names come from the server, never from this page. */
export interface PortalPayment {
  /** Registered provider name; the page runs only providers it has a launcher for. */
  provider: string
  environment: 'test' | 'live'
  /** URY order types that may pay online (worked out by the server); empty = every order type. */
  order_types: string[]
  endpoints: { create: string; status: string; mock_checkout?: string | null }
}

/** Phone verification step. Endpoint names come from the server, never from this page. */
export interface PortalOtp {
  enabled: boolean
  /** True when the server refuses an unverified order that carries a phone. */
  required?: boolean
  code_length?: number
  max_attempts?: number
  resend_seconds?: number
  request: string
  verify: string
  /** Methods for a verified phone: order history, saved addresses, cancel. */
  account?: {
    orders?: string
    reorder?: string
    addresses?: string
    save_address?: string
    delete_address?: string
    cancel?: string
  }
}

export interface MenuItem {
  item: string
  item_name: string
  rate: number
  special_dish: number
  disabled: number
  item_image: string | null
  /** Optional width -> URL map of resized variants (additive; absent until the server sends it). */
  item_image_variants?: ImageVariants
  course: string | null
  course_label: string | null
  /** 1 when the item is only a variant or add-on of another menu item (not a dish of its own). */
  option_only?: number
}

export interface MenuResponse {
  items: MenuItem[]
  modified_time: string | null
  name: string | null
}

export interface OrderItem {
  item_code: string
  item_name: string
  qty: number
  comment: string | null
  rate: number
  amount: number
}

export interface CustomerOrder {
  invoice: string | null
  table?: string | null
  order_type?: string
  // Pickup reference code (derived from the invoice name) — the only
  // identifier a QR Pickup customer has, since there's no table to point
  // to. Present (possibly null before an order exists) on every response.
  pickup_code?: string | null
  items: OrderItem[]
  grand_total: number
  /** What Pay Online asks for now. Null: the server cannot tell at the moment. */
  amount_due?: number | null
  billed: boolean
  // Returned by add_customer_items only, worked out by the server: the
  // invoice's extra charges (e.g. a delivery fee), their total and the
  // minimum order total. Shown as given; the client never computes them.
  charges?: { description: string; amount: number }[]
  charges_total?: number
  min_total?: number | null
  /** On a look-up by key: the session has expired and takes no more orders. */
  session_expired?: boolean
}

export interface OrderStatus {
  session_status: string
  invoice: string | null
  billed?: boolean
  submitted?: boolean
  /** The order was cancelled (by the guest, a verified member or staff). */
  cancelled?: boolean
  /** Online money covers the whole open bill. */
  fully_paid_online?: boolean
  open_requests?: { name: string; request_type: string; status: string }[]
}

// Persist the full ordering context (not just the opaque session token)
// across the browser session — a page refresh/resume must not force a
// customer to rescan, and must not lose capabilities/table/layout either
// (a session-token-only resume can't reconstruct those without another
// round trip the backend doesn't offer for an already-open session).
const SESSION_KEY = 'ury_order_session'
const CONTEXT_KEY = 'ury_order_context'

export function getStoredSession(): string | null {
  return sessionStorage.getItem(SESSION_KEY)
}

export function getStoredContext(): OrderingContext | null {
  const raw = sessionStorage.getItem(CONTEXT_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as OrderingContext
  } catch {
    return null
  }
}

export function clearStoredContext() {
  const session = sessionStorage.getItem(SESSION_KEY)
  if (session) clearVerified(session)
  sessionStorage.removeItem(SESSION_KEY)
  sessionStorage.removeItem(CONTEXT_KEY)
  sessionStorage.removeItem(WEB_TARGET_KEY)
}

function storeContext(context: OrderingContext) {
  sessionStorage.setItem(SESSION_KEY, context.session)
  sessionStorage.setItem(CONTEXT_KEY, JSON.stringify(context))
}

// Every whitelisted Frappe method response is wrapped as {"message": <actual
// return value>} — call.get/call.post return that whole envelope as-is
// (frappe-js-sdk does not unwrap it; see pos/src/lib/menu-api.ts's
// GetMenuResponse for the same established pattern in this codebase). Every
// function below must unwrap `.message` itself. Missing this doesn't throw —
// it silently produces `undefined` fields (e.g. `context.session` would be
// undefined instead of a string), which cascades into every subsequent call
// silently sending no value for that parameter at all. Confirmed live via
// browser network capture: get_customer_menu was called with an entirely
// empty query string because the "session" it was given was undefined.
interface FrappeResponse<T> {
  message: T
}

export async function bootstrap(token: string): Promise<OrderingContext> {
  const response = await call.get<FrappeResponse<OrderingContext>>(`${M}.get_ordering_context`, { token })
  storeContext(response.message)
  return response.message
}

/** Open a guest session for the web portal (no QR token, no device). */
const WEB_TARGET_KEY = 'ury_order_web_target'

function setStoredWebTarget(target: string, mode: string) {
  sessionStorage.setItem(WEB_TARGET_KEY, `${target}|${mode}`)
}

/** Branch or profile the stored web session was opened for. */
export function getStoredWebTarget(): string | null {
  return sessionStorage.getItem(WEB_TARGET_KEY)?.replace(/\|[^|]*$/, '') ?? null
}

/**
 * The stored web session, if it was opened for this branch/profile and order
 * type. A refresh keeps the same session (and so the same invoice); a changed
 * link or mode opens a new one.
 */
export function getStoredWebContext(target: string, mode: string): OrderingContext | null {
  if (sessionStorage.getItem(WEB_TARGET_KEY) !== `${target}|${mode}`) return null
  const context = getStoredContext()
  return context && context.source === 'Web' ? context : null
}

export async function openWebSession(
  profileOrBranch: string,
  mode: 'Take Away' | 'Delivery',
): Promise<OrderingContext> {
  const response = await call.post<FrappeResponse<OrderingContext>>(`${M}.open_web_session`, {
    profile_or_branch: profileOrBranch,
    mode,
  })
  storeContext(response.message)
  setStoredWebTarget(profileOrBranch, mode)
  return response.message
}

export async function bootstrapDevice(deviceId: string, deviceCredential: string): Promise<OrderingContext> {
  const response = await call.get<FrappeResponse<OrderingContext>>(`${M}.get_ordering_context`, {
    device_id: deviceId,
    device_credential: deviceCredential,
  })
  storeContext(response.message)
  return response.message
}

export async function assignDeviceTable(
  deviceId: string,
  deviceCredential: string,
  staffPin: string,
  table: string,
): Promise<OrderingContext> {
  const response = await call.post<FrappeResponse<OrderingContext>>(`${M}.assign_device_table`, {
    device_id: deviceId,
    device_credential: deviceCredential,
    staff_pin: staffPin,
    table,
  })
  storeContext(response.message)
  return response.message
}

export async function getMenu(session: string): Promise<MenuResponse> {
  const response = await call.get<FrappeResponse<MenuResponse>>(`${M}.get_customer_menu`, { session })
  return response.message
}

/**
 * The running order, plus whether the order call sent with this key and these
 * items got there: `same`, `different` (the key arrived with other items) or null.
 * `closeIfMissing` ends the session on null, so the call cannot arrive there later.
 */
export async function findSentOrder(
  session: string,
  idempotencyKey: string,
  items: KeyedLine[],
  closeIfMissing = false,
): Promise<CustomerOrder & { received?: 'same' | 'different' | null }> {
  // POST: the items can be too long for a URL.
  const response = await call.post<FrappeResponse<CustomerOrder & { received?: 'same' | 'different' | null }>>(
    `${M}.get_customer_order`,
    { session, idempotency_key: idempotencyKey, items: JSON.stringify(items), ...(closeIfMissing ? { close_if_missing: 1 } : {}) },
  )
  return response.message
}

export async function getCurrentOrder(session: string): Promise<CustomerOrder> {
  const response = await call.get<FrappeResponse<CustomerOrder>>(`${M}.get_customer_order`, { session })
  return response.message
}

/**
 * Customer details for a pickup or delivery order. The server does not
 * interpret them itself: they reach the order policy hook as request fields
 * (the hook finds or creates the customer by phone, checks the area, adds the
 * delivery fee and enforces the minimum).
 */
export interface CheckoutFields {
  name: string
  phone: string
  address?: string
  area?: string
  /** Customer chose to earn loyalty points with this order. */
  loyalty_opt_in?: boolean
  /** Proof of a verified phone from the optional OTP step; the server ignores it for any other phone. */
  otp_token?: string
  /** Order note for the kitchen (length limited by the server's config). */
  notes?: string
  /** JSON `{kind, value?}`; the server prices it. */
  tip?: string
  /** JSON `{coupon_code?, reward_id?, points?}`; reserved through the RewardsPort at placement. */
  benefits?: string
  /** The quote the customer saw; the server rejects with QUOTE_STALE on drift. */
  quote_id?: string
  scheduled_for?: string
  /** Delivery only: leave at the door. */
  contactless?: 0 | 1
  payment_method?: 'online' | 'counter'
}

// `variant` and `addons` are item codes only; the server resolves prices.
export async function addItems(
  session: string,
  items: { item: string; qty: number; comment?: string; variant?: string; addons?: string[] }[],
  options?: { idempotencyKey?: string; fields?: CheckoutFields },
): Promise<CustomerOrder> {
  const response = await call.post<FrappeResponse<CustomerOrder>>(`${M}.add_customer_items`, {
    session,
    items: JSON.stringify(items),
    ...(options?.idempotencyKey ? { idempotency_key: options.idempotencyKey } : {}),
    ...(options?.fields ?? {}),
  })
  return response.message
}

export type KitchenState = 'QUEUED' | 'IN_PREPARATION' | 'READY' | 'SERVED'

export interface CustomerKitchenStatus {
  invoice: string | null
  /** Least advanced state of the order's items; null while there is no order. */
  stage: KitchenState | null
  items: Record<string, KitchenState>
}

export async function getCustomerOrderStatus(session: string): Promise<CustomerKitchenStatus> {
  const response = await call.get<FrappeResponse<CustomerKitchenStatus>>(
    'ury.ury.api.ury_order_kot_status.get_customer_order_status',
    { session },
  )
  return response.message
}

export interface ProductOption {
  item_code: string
  item_name: string
  image: string | null
  // Null when no `Item Price` row exists for the resolved price list — the
  // caller must handle a missing rate gracefully, not assume it's always set.
  rate: number | null
}

export interface ProductDetail {
  item_code: string
  item_name: string
  // Null when the profile's `show_item_descriptions` capability is off.
  description: string | null
  // Null when the profile's `show_item_images` capability is off.
  image: string | null
  image_variants?: ImageVariants
  variants: ProductOption[]
  addons: ProductOption[]
}

export async function getCustomerProduct(session: string, itemCode: string): Promise<ProductDetail> {
  const response = await call.get<FrappeResponse<ProductDetail>>(`${M}.get_customer_product`, {
    session,
    item_code: itemCode,
  })
  return response.message
}

export async function requestBill(session: string): Promise<{ status: string; request: string }> {
  const response = await call.post<FrappeResponse<{ status: string; request: string }>>(`${M}.request_bill`, { session })
  return response.message
}

export interface WebBranch {
  branch: string
  order_types: ('Take Away' | 'Delivery')[]
}

/** Branches open for web ordering, for the portal landing page (a link with no branch). */
export async function getWebBranches(): Promise<WebBranch[]> {
  const response = await call.get<FrappeResponse<WebBranch[]>>(`${M}.get_web_branches`)
  return response.message ?? []
}

export async function getStatus(session: string): Promise<OrderStatus> {
  const response = await call.get<FrappeResponse<OrderStatus>>(`${M}.get_order_status`, { session })
  return response.message
}

/** The same for an active guest: moves the end of the session, which a GET cannot do. */
export async function keepSessionOpen(session: string): Promise<OrderStatus> {
  const response = await call.post<FrappeResponse<OrderStatus>>(`${M}.keep_session_open`, { session })
  return response.message
}

export interface PaymentRequestResult {
  payment_request: string
  amount: number
  currency: string
  payment_url: string | null
  status: string
}

export interface PaymentStatusResult {
  status: string | null
  payment_request?: string
  amount?: number
  /** Nothing is left to pay online, or the bill is closed. */
  settled?: boolean
}

export async function createPaymentRequest(session: string): Promise<PaymentRequestResult> {
  const response = await call.post<FrappeResponse<PaymentRequestResult>>(`${M}.create_payment_request`, { session })
  return response.message
}

export async function getPaymentStatus(session: string): Promise<PaymentStatusResult> {
  // POST: the server may add money it received to the bill, and rolls back what a GET writes.
  const response = await call.post<FrappeResponse<PaymentStatusResult>>(`${M}.get_payment_status`, { session })
  return response.message
}

export async function sharePaymentLink(
  session: string,
  recipient: string,
): Promise<{ status: string; payment_request: string }> {
  const response = await call.post<FrappeResponse<{ status: string; payment_request: string }>>(
    `${M}.share_payment_link`,
    { session, recipient },
  )
  return response.message
}

/**
 * Cancel the guest's own order. A verified phone's token rides along so the
 * server can tell the same person; without one the call is the plain guest cancel.
 */
export async function cancelCustomerOrder(
  session: string,
  invoice: string,
  otpToken?: string | null,
): Promise<{ invoice: string; cancelled: boolean; already_cancelled: boolean }> {
  const response = await call.post<FrappeResponse<{ invoice: string; cancelled: boolean; already_cancelled: boolean }>>(
    `${M}.cancel_customer_order`,
    { session, invoice, ...(otpToken ? { otp_token: otpToken } : {}) },
  )
  return response.message
}
