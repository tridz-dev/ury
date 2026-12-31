import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { UryLogo } from "./shared/UryLogo";
import { useOtpVerification } from "../hooks/useOtpVerification";
import { useIdleReset } from "../hooks/useIdleReset";
import { useOrderTracking } from "../hooks/useOrderTracking";
import { useOrderingSession } from "../hooks/useOrderingSession";
import type { CustomerOrder, OrderingContext } from "../lib/api";
import CategoryTabs from "./shared/CategoryTabs";
import SearchBar from "./shared/SearchBar";
import ClosedOrderDialog from "./shared/ClosedOrderDialog";
import MenuGrid from "./shared/MenuGrid";
import ProductDetail from "./shared/ProductDetail";
import CartPage from "./shared/CartPage";
import CheckoutScreen from "./shared/CheckoutScreen";
import OrderStatusScreen from "./shared/OrderStatusScreen";
import OnlinePaymentStep from "./shared/OnlinePaymentStep";
import { paymentOffered } from "../lib/onlinePayment";
import RegistryModeSelector from "./shared/RegistryModeSelector";
import { setSessionServiceMode } from "../lib/serviceModes";
import type { PublicEntry } from "../modes/types";
import BranchPicker from "./shared/BranchPicker";
import PortalCheckoutScreen from "./shared/PortalCheckoutScreen";
import { CheckoutStepper } from "./shared/checkout/CheckoutSections";
import AccountGate from "./shared/AccountGate";
import MyOrdersScreen from "./shared/MyOrdersScreen";
import MemberCardScreen from "./shared/MemberCardScreen";
import { linkOrderRef, peekWaDestination, takeWaDestination } from "../lib/waLink";
import LinkOrderScreen from "./shared/LinkOrderScreen";
import SavedAddressesScreen from "./shared/SavedAddressesScreen";
import { buildReorder } from "../lib/reorder";
import { formatMoney } from "../lib/cartLine";
import { loadOrderExtras, saveOrderExtras } from "../lib/cartStorage";
import { I18nProvider, pageLocale, translate, useI18n } from "../i18n";
import MenuHome from "../menu/MenuHome";
import { useMenuFacts } from "../menu/useMenuFacts";

interface LayoutProps {
  initialContext?: OrderingContext;
}

const ACCOUNT_TITLES = {
  orders: "checkout.my_orders",
  addresses: "checkout.saved_addresses",
  points: "account.points",
  card: "account.card",
  voucher: "account.voucher",
} as const;

function MobileQRLayout({ initialContext }: LayoutProps) {
  const {
    context,
    menu,
    fullMenu,
    order,
    orderStatus,
    receivedNotice,
    cart,
    loading,
    submitting,
    error,
    billRequested,
    paymentRequest,
    payingOnline,
    screen,
    detailItemCode,
    addToCart,
    decrementCart,
    submitCart,
    handleRequestBill,
    payOnline,
    resetSession,
    isPortal,
    orderError,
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
    goToMenu,
    goToDetail,
    goToCart,
    fillCart,
    goToCheckout,
    refreshOrder,
    goToStatus,
    closed,
  } = useOrderingSession(initialContext);
  const currency = context?.currency ?? context?.portal?.currency;

  // Service-mode registry: the mode chosen on the selector is bound to the
  // portal session once it opens (modes needing extra fields, such as a
  // delivery address, keep the order-type default until checkout).
  const pendingServiceMode = useRef<PublicEntry | null>(null);
  useEffect(() => {
    const chosen = pendingServiceMode.current;
    const session = context?.session;
    if (!chosen || !session || !isPortal) return;
    pendingServiceMode.current = null;
    if ((chosen.required_fields ?? []).length) return;
    setSessionServiceMode(session, chosen.code).catch(() => undefined);
  }, [context?.session, isPortal]);

  // Optional phone verification for portal checkout (the server decides whether it is offered).
  const verification = useOtpVerification(
    isPortal ? (context?.session ?? null) : null,
    context?.portal?.otp,
    context?.branch ?? null,
  );
  // The server says the phone is not verified (the token ran out): ask again.
  useEffect(() => {
    if (orderError?.kind === "verification") verification.expire();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderError]);

  // Set again when an order is paid on this page, to read the note of it.
  const [, setPaidAt] = useState(0);

  // Account screens (portal only, and only when the server named the endpoints).
  const [accountView, setAccountView] = useState<
    "orders" | "addresses" | "points" | "card" | "voucher" | null
  >(null);
  // One-tap WhatsApp link destination (?order=, ?receipt=, ?voucher=, ?view=points|card), read before the portal steps.
  const [linkRef, setLinkRef] = useState<string | null>(null);
  useEffect(() => {
    peekWaDestination();
  }, []);
  // An order link opened before a branch or mode is chosen shows that order straight away (read-only): no picker first.
  const [linkPreview, setLinkPreview] = useState<string | null>(() =>
    linkOrderRef(peekWaDestination()),
  );
  const endLinkPreview = useCallback((taken: boolean) => {
    if (taken) takeWaDestination();
    setLinkPreview(null);
  }, []);
  const accountOtp =
    isPortal && context?.portal?.otp?.enabled && context.portal.otp.account
      ? context.portal.otp
      : undefined;
  const verifiedNow =
    accountOtp && verification.status === "verified"
      ? verification.verified
      : null;
  // Open the link's destination once the portal session (and its account endpoints) exists.
  useEffect(() => {
    if (!accountOtp || !peekWaDestination()) return;
    const dest = takeWaDestination();
    setLinkPreview(null);
    if (!dest) return;
    if (dest.kind === "order" || dest.kind === "receipt") {
      if (!accountOtp.account?.orders) return;
      setLinkRef(dest.ref);
      setAccountView("orders");
    } else {
      setLinkRef(dest.kind === "voucher" ? dest.ref : null);
      setAccountView(dest.kind);
    }
  }, [accountOtp]);
  const openOrders = accountOtp?.account?.orders
    ? () => setAccountView("orders")
    : undefined;
  const openAddresses = accountOtp?.account?.addresses
    ? () => setAccountView("addresses")
    : undefined;

  // Payment chosen at checkout; "counter" hides the online step on the status page.
  const [payChoice, setPayChoice] = useState<"online" | "counter" | null>(null);

  // Local state for category and search filters
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  // Extract unique categories from menu
  const categories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of menu) {
      const key = item.course || "Uncategorized";
      if (!seen.has(key)) {
        seen.set(key, item.course_label || item.course || "Uncategorized");
      }
    }
    return Array.from(seen.entries()).map(([course, label]) => ({
      course,
      course_label: label,
    }));
  }, [menu]);

  // Filter menu by category and search
  const filteredMenu = useMemo(() => {
    let filtered = menu;
    if (selectedCategory !== null) {
      filtered = filtered.filter(
        (item) => (item.course || "Uncategorized") === selectedCategory,
      );
    }
    if (searchQuery) {
      const lowerQuery = searchQuery.toLowerCase();
      filtered = filtered.filter((item) =>
        item.item_name.toLowerCase().includes(lowerQuery),
      );
    }
    return filtered;
  }, [menu, selectedCategory, searchQuery]);

  function handleStartOver() {
    if (window.confirm("Start over? Your current cart will be cleared.")) {
      resetSession();
    }
  }

  // Idle-reset: for a QR/link session (no device credential) resetSession
  // clears storage and falls back to the "missing ordering code" error,
  // requiring a fresh scan — resetSession already encodes that distinction,
  // so no separate device/QR branch is needed here.
  // Portal sessions (opened from a link) never reset on idle: the customer's
  // cart survives until they order or leave.
  useIdleReset(
    () => resetSession({ idle: true }),
    isPortal ? null : (context?.session_idle_timeout_minutes ?? 30) * 60000,
  );

  // Portal orders show a live stepper; QR orders keep the plain confirmation.
  const tracking = useOrderTracking(
    context?.session ?? null,
    // Off while an account screen is open, so coming back (after a cancel in
    // My orders, say) reads the status again at once.
    isPortal && screen === "status" && !accountView,
  );
  const flagship = useMenuFacts(menu, context, pageLocale());

  // Handle product card click — check if detail is enabled
  function handleProductClick(itemCode: string) {
    if (context?.capabilities.product_detail_enabled) {
      goToDetail(itemCode);
    } else {
      // Add to cart directly if detail is disabled
      const item = menu.find((m) => m.item === itemCode);
      if (item) addToCart(item);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground">
        Loading menu…
      </div>
    );
  }

  if (closed) {
    return (
      <ClosedOrderDialog open unsent={cartCount > 0} onStartAgain={isPortal ? startNewOrder : () => resetSession({ another: true })} />
    );
  }

  if (linkPreview && (needsBranch || needsMode)) {
    return (
      <I18nProvider locale={pageLocale()}>
        <LinkOrderScreen orderRef={linkPreview} onDone={endLinkPreview} />
      </I18nProvider>
    );
  }

  if (needsBranch) {
    return <BranchPicker onChoose={chooseBranch} />;
  }

  if (needsMode) {
    return (
      <RegistryModeSelector
        branch={entry.target}
        onChoose={(mode, serviceMode) => {
          pendingServiceMode.current = serviceMode;
          chooseMode(mode);
        }}
      />
    );
  }

  if (error && !context) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-center text-destructive">
        {error}
      </div>
    );
  }

  if (accountView && accountOtp) {
    return (
      <I18nProvider locale={pageLocale()}>
      <AccountGate
        title={translate(pageLocale(), ACCOUNT_TITLES[accountView])}
        onBack={() => setAccountView(null)}
        verification={verification}
        defaultDialCode={context?.portal?.default_dial_code}
      >
        {(v) =>
          accountView === "points" || accountView === "card" || accountView === "voucher" ? (
            <MemberCardScreen
              verified={v}
              member={verification.verified?.member}
              view={accountView}
              voucher={linkRef}
              onOrder={() => setAccountView(null)}
            />
          ) : accountView === "orders" ? (
            <MyOrdersScreen
              otp={accountOtp}
              verified={v}
              highlight={linkRef}
              currency={currency}
              onExpired={verification.expire}
              onReorder={(payload) => {
                const result = buildReorder(payload, fullMenu ?? menu);
                if (result.added > 0) fillCart(result.cart);
                return result;
              }}
              onViewCart={() => {
                setAccountView(null);
                goToCart();
              }}
            />
          ) : (
            <SavedAddressesScreen
              otp={accountOtp}
              verified={v}
              areas={context?.portal?.delivery_areas}
              onExpired={verification.expire}
            />
          )
        }
      </AccountGate>
      </I18nProvider>
    );
  }

  // `source` (not the absence of a table) is the authoritative signal for
  // pickup mode — set server-side by _verify_qr_token/_resolve_device, never
  // guessed from context.table being falsy.
  const isPickup = context?.source === "QR Pickup";

  // Menu screen: header + category tabs + search bar + product grid
  if (screen === "menu" && context?.capabilities.flagship_menu !== false) {
    return (
      <I18nProvider locale={pageLocale()}>
        <FlagshipMenuTitle
          isPickup={isPickup}
          orderType={context?.order_type}
          table={context?.table}
        >
          {(title) => (
            <MenuHome
              menu={flagship.menu}
              priceFinal={flagship.priceFinal}
              cart={cart}
              cartLines={cartItems}
              cartCount={cartCount}
              cartTotal={cartTotal}
              currency={currency}
              title={title}
              subtitle={isPortal ? context?.branch : null}
              showImages={context?.capabilities.show_item_images ?? false}
              detailEnabled={!!context?.capabilities.product_detail_enabled}
              error={error}
              orderSoFar={
                order && order.items.length > 0 ? (
                  <OrderSoFar order={order} pickup={isPickup} currency={currency} />
                ) : null
              }
              onAdd={addToCart}
              onDecrement={decrementCart}
              onOpenDetail={goToDetail}
              onViewCart={goToCart}
              onStartOver={isPortal ? undefined : handleStartOver}
            />
          )}
        </FlagshipMenuTitle>
      </I18nProvider>
    );
  }

  if (screen === "menu") {
    return (
      <div className="min-h-screen pb-28">
        <header className="sticky top-0 z-20 flex items-center justify-between border-b bg-background/95 px-4 py-3 backdrop-blur">
          <div className="flex items-center gap-3">
            <UryLogo />
            <div className="flex flex-col leading-tight">
            <h1 className="text-lg font-semibold">
              {isPickup || context?.order_type === "Take Away"
                ? "Order for Pickup"
                : context?.order_type === "Delivery"
                  ? "Order for Delivery"
                  : context?.table
                    ? `Table ${context.table}`
                    : "Order"}
            </h1>
            {isPortal && context?.branch && (
              <p className="text-xs text-muted-foreground">{context.branch}</p>
            )}
            </div>
          </div>
          {!isPortal && (
            <button
              onClick={handleStartOver}
              className="rounded-md border px-2 py-1 text-xs font-medium text-muted-foreground"
            >
              Start Over
            </button>
          )}
        </header>

        {error && (
          <div className="mx-4 mt-3 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </div>
        )}

        {order && order.items.length > 0 && (
          <section className="mx-4 mt-4 rounded-lg border p-3">
            <h2 className="mb-2 text-sm font-medium text-muted-foreground">
              Your order so far
            </h2>
            {isPickup && order.pickup_code && (
              <p className="mb-2 rounded-md bg-muted p-2 text-center text-sm font-semibold">
                Pickup code: {order.pickup_code}
              </p>
            )}
            <ul className="space-y-1 text-sm">
              {order.items.map((row, idx) => (
                <li
                  key={`${row.item_code}-${idx}`}
                  className="flex justify-between"
                >
                  <span>
                    {row.item_name} × {row.qty}
                  </span>
                  <bdi>{formatMoney(row.amount, currency)}</bdi>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex justify-between border-t pt-2 text-sm font-semibold">
              <span>Total</span>
              <bdi>{formatMoney(order.grand_total, currency)}</bdi>
            </div>
          </section>
        )}

        <CategoryTabs
          categories={categories}
          activeCourse={selectedCategory}
          onSelect={setSelectedCategory}
        />

        <div className="mx-4 mt-4">
          <SearchBar
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search menu..."
          />
        </div>

        {/* MenuGrid layers V3-44 availability gating (sold-out badge/disabled
            state) on top of the shared ProductCard — same pattern as
            TabletLayout/LandscapeKioskLayout. */}
        <MenuGrid
          menu={filteredMenu}
          cart={cart}
          showImage={context?.capabilities.show_item_images ?? false}
          onItemClick={(item) => handleProductClick(item.item)}
          gridClassName="mx-4 mt-4 grid grid-cols-2 gap-3 md:grid-cols-3"
          cardClassName="flex flex-col cursor-pointer overflow-hidden rounded-lg border transition active:scale-[0.98]"
          imageClassName="h-24 w-full object-cover"
          branch={context?.branch}
          company={context?.company}
          currency={currency}
        />

        {cartCount > 0 && (
          <div className="fixed inset-x-0 bottom-0 border-t bg-background p-4">
            <button
              onClick={goToCart}
              className="w-full rounded-md bg-primary py-3 font-medium text-primary-foreground"
            >
              View Cart ({cartCount} item{cartCount > 1 ? "s" : ""}) •{" "}
              {formatMoney(cartTotal, currency)}
            </button>
          </div>
        )}
      </div>
    );
  }

  // Detail screen
  if (screen === "detail" && detailItemCode) {
    const menuItem = menu.find((m) => m.item === detailItemCode);
    if (!menuItem) {
      return (
        <div className="flex h-screen items-center justify-center text-destructive">
          Item not found
        </div>
      );
    }
    return (
      <ProductDetail
        session={context!.session}
        itemCode={detailItemCode}
        menuItem={menuItem}
        menu={menu}
        currency={currency}
        onAddToCart={addToCart}
        onBack={goToMenu}
      />
    );
  }

  // Cart screen
  if (screen === "cart") {
    return (
      <I18nProvider locale={pageLocale()}>
      <CartPage
        cartItems={cartItems}
        cartCount={cartCount}
        cartTotal={cartTotal}
        itemNotesEnabled={context?.capabilities.item_notes_enabled ?? false}
        currency={currency}
        onIncrement={addToCart}
        onDecrement={decrementCart}
        onBack={goToMenu}
        onCheckout={goToCheckout}
        className="flex h-screen flex-col"
      />
      </I18nProvider>
    );
  }

  // Checkout screen
  if (screen === "checkout") {
    return (
      <I18nProvider locale={pageLocale()}>
      <CheckoutFrame onBack={goToCart} portal={isPortal}>
          {isPortal ? (
            <PortalCheckoutScreen
              orderType={
                context?.order_type === "Delivery" ? "Delivery" : "Take Away"
              }
              cartItems={cartItems}
              cartCount={cartCount}
              cartTotal={cartTotal}
              submitting={submitting}
              error={orderError}
              areas={context?.portal?.delivery_areas}
              defaultDialCode={context?.portal?.default_dial_code}
              quote={{
                delivery_fee: context?.portal?.delivery_fee,
                min_total: context?.portal?.min_total,
              }}
              currency={currency}
              verification={verification}
              accountOtp={accountOtp}
              onMyOrders={openOrders}
              onSavedAddresses={openAddresses}
              session={context?.session}
              checkout={context?.portal?.checkout}
              onlineAvailable={paymentOffered(
                context?.portal?.payment,
                context?.order_type,
              )}
              onSubmit={(fields) => {
                setPayChoice(fields.payment_method ?? null);
                submitCart(fields).then((success) => {
                  if (success) goToStatusPage();
                });
              }}
            />
          ) : (
            <CheckoutScreen
              order={order}
              onRefreshOrder={refreshOrder}
              currency={currency}
              error={error}
              capabilities={{
                customer_payment_enabled:
                  context?.capabilities.customer_payment_enabled ?? false,
                pay_at_counter_enabled:
                  context?.capabilities.pay_at_counter_enabled ?? false,
                request_bill_enabled:
                  context?.capabilities.request_bill_enabled ?? false,
              }}
              cartItems={cartItems}
              cartCount={cartCount}
              cartTotal={cartTotal}
              submitting={submitting}
              payingOnline={payingOnline}
              billRequested={billRequested}
              paymentRequest={paymentRequest}
              onSubmitCart={() => {
                submitCart().then((success) => {
                  if (success) goToStatus();
                });
              }}
              onPayOnline={async () => {
                if (cartItems.length > 0 && !(await submitCart())) return;
                payOnline();
              }}
              onRequestBill={handleRequestBill}
            />
          )}
      </CheckoutFrame>
      </I18nProvider>
    );
  }

  // Status screen
  if (screen === "status") {
    const canAddMore =
      context?.capabilities.add_to_running_table_enabled ?? false;
    if (isPortal) {
      const session = context?.session;
      const invoice = order?.invoice;
      const extras = session && invoice ? loadOrderExtras(session, invoice) : null;
      // The server knows about further rounds and refunds. The browser's own
      // note only covers the time until it has answered after the payment.
      const paidOnline =
        !!invoice &&
        (tracking.status?.fully_paid_online === true ||
          (extras?.paid_total === order?.grand_total && !(tracking.statusAt > (extras?.paid_at ?? 0))));
      return (
        <I18nProvider locale={pageLocale()}>
        <OrderStatusScreen
          status={tracking.status ?? orderStatus}
          receivedNotice={receivedNotice}
          isPickup={context?.order_type !== "Delivery"}
          pickupCode={order?.pickup_code}
          canAddMore={canAddMore && tracking.stage !== "paid" && !paidOnline}
          onAddMore={() => {
            goToMenu();
            setSelectedCategory(null);
            setSearchQuery("");
          }}
          tracking={{ stage: tracking.stage, error: tracking.error }}
          order={order}
          onNewOrder={startNewOrder}
          currency={currency}
          orderType={context?.order_type}
          onMyOrders={verifiedNow ? openOrders : undefined}
          onSavedAddresses={verifiedNow ? openAddresses : undefined}
          paymentSlot={
            context?.portal?.payment &&
            order?.invoice &&
            tracking.stage !== "paid" &&
            payChoice !== "counter" &&
            paymentOffered(context.portal.payment, order.order_type ?? context.order_type) ? (
              <OnlinePaymentStep
                config={context.portal.payment}
                session={context.session}
                invoice={order.invoice}
                paid={paidOnline}
                onPaid={() => {
                  if (!session || !invoice) return;
                  const now = Date.now();
                  saveOrderExtras(session, { ...extras, invoice, paid_total: order.grand_total, paid_at: now });
                  setPaidAt(now);
                }}
              />
            ) : undefined
          }
        />
        </I18nProvider>
      );
    }
    return (
      <I18nProvider locale={pageLocale()}>
      <OrderStatusScreen
        status={orderStatus}
        receivedNotice={receivedNotice}
        isPickup={isPickup}
        pickupCode={isPickup ? order?.pickup_code : undefined}
        canAddMore={canAddMore && !isPickup}
        onAddMore={() => {
          goToMenu();
          setSelectedCategory(null);
          setSearchQuery("");
        }}
        onDone={() => resetSession()}
      />
      </I18nProvider>
    );
  }

  return null;
}

export default MobileQRLayout;

/** Header title for the flagship menu from the session's mode, in the page language. */
function FlagshipMenuTitle({
  isPickup,
  orderType,
  table,
  children,
}: {
  isPickup: boolean;
  orderType?: string | null;
  table?: string | null;
  children: (title: string) => ReactNode;
}) {
  const { t } = useI18n();
  const title =
    isPickup || orderType === "Take Away"
      ? t("web.menu.pickupLabel")
      : orderType === "Delivery"
        ? t("web.menu.deliveryLabel")
        : table
          ? t("web.menu.tableLabel", { n: table })
          : t("web.menu.orderLabel");
  return <>{children(title)}</>;
}

function OrderSoFar({
  order,
  pickup,
  currency,
}: {
  order: CustomerOrder;
  pickup: boolean;
  currency?: string | null;
}) {
  const { t } = useI18n();
  return (
    <section className="rounded-2xl border p-4">
      <h2 className="mb-2 text-sm font-medium text-muted-foreground">{t("web.menu.soFar")}</h2>
      {pickup && order.pickup_code && (
        <p className="mb-2 rounded-xl bg-muted p-2 text-center text-sm font-semibold">{order.pickup_code}</p>
      )}
      <ul className="space-y-1 text-sm">
        {order.items.map((row, idx) => (
          <li key={`${row.item_code}-${idx}`} className="flex justify-between gap-2">
            <span>
              {row.item_name} × {row.qty}
            </span>
            <span className="hp-num">{formatMoney(row.amount, currency)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex justify-between border-t pt-2 text-sm font-semibold">
        <span>{t("web.menu.cartTotal")}</span>
        <span className="hp-num">{formatMoney(order.grand_total, currency)}</span>
      </div>
    </section>
  );
}

function CheckoutFrame({
  onBack,
  portal,
  children,
}: {
  onBack: () => void;
  portal: boolean;
  children: ReactNode;
}) {
  const { t, dir, locale } = useI18n();
  return (
    <div
      className="flex h-screen flex-col overflow-y-auto bg-muted/30"
      dir={dir}
      lang={locale}
      data-testid="checkout-frame"
    >
      <header className="sticky top-[env(safe-area-inset-top,0px)] z-30 space-y-3 border-b bg-background px-4 py-3">
        <div className="mx-auto flex w-full max-w-2xl items-center gap-2">
          <button
            onClick={onBack}
            className="rounded-md border px-3 py-2 text-sm font-medium"
            aria-label={t("checkout.back")}
          >
            <span aria-hidden="true" className="inline-block rtl:rotate-180">←</span>{" "}
            {t("checkout.back")}
          </button>
          <h1 className="flex-1 text-center font-display text-xl">{t("checkout.title")}</h1>
          <span className="hidden w-[92px] sm:block" aria-hidden="true" />
        </div>
        {portal && (
          <div className="mx-auto w-full max-w-2xl">
            <CheckoutStepper />
          </div>
        )}
      </header>
      <div className="flex-1 pb-4">{children}</div>
    </div>
  );
}
