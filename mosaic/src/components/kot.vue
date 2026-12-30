<template>
  <div class="relative pb-16 font-[family-name:var(--s)]">
    <!-- Everything the cook must not miss stays under the header while scrolling. -->
    <div class="sticky top-16 z-30">
      <div
        v-if="lostSince"
        role="alert"
        data-testid="connection-lost"
        class="flex flex-wrap items-center justify-between gap-3 bg-[var(--rd)] px-4 py-3 text-[var(--panel)]"
      >
        <div>
          <p class="text-3xl font-bold">
            {{ signedOut ? __("Not Permitted") : __("Connection lost since {0}", clock(lostSince)) }}
          </p>
          <p class="text-xl font-semibold">
            <span v-if="signedOut">{{ __("Log in to access this page.") }}</span>
            <span v-if="lastOkAt">{{ __("Orders shown are from {0} and may be out of date.", clock(lastOkAt)) }}</span>
            <span v-else>{{ __("Orders could not be loaded.") }}</span>
            {{ __("Retrying automatically.") }}
          </p>
        </div>
        <button
          v-if="signedOut"
          type="button"
          class="min-h-14 rounded-lg bg-[var(--panel)] px-6 text-xl font-bold text-[var(--rd)]"
          @click="redirectToLogin"
        >
          {{ __("Login") }}
        </button>
        <button
          v-else
          type="button"
          class="min-h-14 rounded-lg bg-[var(--panel)] px-6 text-xl font-bold text-[var(--rd)]"
          @click="fetchKOT"
        >
          {{ __("Retry now") }}
        </button>
      </div>

      <p
        v-else-if="socketDown"
        data-testid="live-off"
        class="border-b border-[var(--am-b)] bg-[var(--am-t)] px-4 py-3 text-xl font-semibold text-[var(--am)]"
      >
        {{ __("Live updates are off. Checking every 10 seconds; new orders may not make a sound.") }}
      </p>

      <div
        v-if="actionError"
        role="alert"
        data-testid="action-error"
        class="flex items-center justify-between gap-3 border-b-4 border-[var(--rd)] bg-[var(--rd-t)] px-4 py-3 text-[var(--rd)]"
      >
        <div class="min-w-0">
          <p class="text-2xl font-bold">{{ actionError.title }}</p>
          <p v-if="actionError.message" dir="auto" class="text-xl font-semibold">{{ actionError.message }}</p>
        </div>
        <button type="button" class="min-h-14 shrink-0 rounded-lg border-2 border-[var(--rd)] px-5 text-xl font-bold" @click="actionError = null">
          {{ __("Close") }}
        </button>
      </div>

      <div
        v-if="kotErrorAlert"
        class="flex items-center justify-between gap-3 border-b-4 border-[var(--rd)] bg-[var(--rd-t)] px-4 py-3 text-[var(--rd)]"
      >
        <div class="min-w-0">
          <p class="text-2xl font-bold">{{ __("Order Delayed") }}</p>
          <p class="text-xl font-semibold">
            <span v-if="!daily_order_number">{{ __("Invoice: {0}", kotErrorAlert.invoice.slice(-4)) }}</span>
            <span v-else>{{ __("Order #: {0}", kotErrorAlert.order_no) }}</span>
            | {{ __("Table: {0}", kotErrorAlert.tableortakeaway) }} | {{ __("Time: {0}", kotErrorAlert.timestamp) }}
          </p>
        </div>
        <button type="button" class="min-h-14 shrink-0 rounded-lg border-2 border-[var(--rd)] px-5 text-xl font-bold" @click="hideKotErrorAlert">
          {{ __("Close") }}
        </button>
      </div>

      <button
        v-if="showAudioAlertMessage"
        type="button"
        class="block min-h-14 w-full border-b border-[var(--am-b)] bg-[var(--am-t)] px-4 text-xl font-bold text-[var(--am)]"
        @click="hideAudioAlertMessage"
      >
        {{ __("Audio notifications disabled. Click anywhere to enable.") }}
      </button>
    </div>

    <!-- "No active orders" is only said after a reply that is still current. -->
    <div v-if="tickets.length === 0" class="px-4 py-16 text-center text-3xl font-semibold">
      <p v-if="lostSince" data-testid="orders-unknown" class="text-[var(--rd)]">
        {{ __("Do not assume the kitchen is clear. Check with the captain.") }}
      </p>
      <p v-else-if="!lastOkAt" class="text-[var(--t3)]">{{ __("Loading orders...") }}</p>
      <p v-else data-testid="no-orders" class="text-[var(--t3)]">{{ __("No active orders for {0}", production) }}</p>
    </div>

    <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] items-start gap-5 p-4">
      <article
        v-for="ticket in tickets"
        :key="ticket.name"
        data-testid="ticket"
        class="flex min-w-0 flex-col gap-3 rounded-lg border-2 p-4"
        :class="ticket.color"
      >
        <header class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h2 class="break-words text-4xl font-bold text-[var(--t1)]">
              <span v-if="ticket.tableortakeaway === 'Takeaway'">{{ __("Takeaway") }}</span>
              <span v-else>{{ __("Table") }} <bdi>{{ ticket.tableortakeaway }}</bdi></span>
            </h2>
            <p class="text-2xl font-semibold text-[var(--t1)]">
              {{ __("Order") }}
              <bdi class="font-[family-name:var(--m)]">{{ orderNumber(ticket) }}</bdi>
            </p>
            <p class="break-words text-base font-medium text-[var(--t2)]"><bdi>{{ ticket.user }}</bdi></p>
          </div>
          <div
            dir="ltr"
            data-testid="ticket-age"
            class="shrink-0 whitespace-nowrap font-[family-name:var(--m)] text-4xl font-bold tabular-nums"
            :class="isOverdue(ticket) ? 'text-[var(--rd)]' : 'text-[var(--t1)]'"
          >
            {{ calculateTimeRemaining(ticket.creation).label }}
          </div>
        </header>

        <p v-if="ticket.is_aggregator" class="text-xl font-semibold text-[var(--t1)]">
          {{ __("Aggregator") }} <bdi>{{ ticket.customer_name }}</bdi><br />
          {{ __("Aggregator ID") }} <bdi>{{ ticket.aggregator_id }}</bdi>
        </p>
        <p v-if="ticket.type === 'Duplicate'" class="text-2xl font-bold text-[var(--rd)]">
          {{ __("Duplicate KOT ( CHECK WITH CAPTAIN )") }}
        </p>
        <p
          v-else-if="ticket.type !== 'New Order'"
          class="text-2xl font-bold"
          :class="isCancelTicket(ticket) ? 'text-[var(--rd)]' : 'text-[var(--am)]'"
        >
          {{ __(ticket.type) }}
        </p>
        <p v-if="ticket.comments" dir="auto" class="break-words text-xl font-bold text-[var(--t1)]">
          {{ ticket.comments }}
        </p>
        <p v-if="ticket.order_note_changed" data-testid="order-note-changed" class="text-xl font-bold text-[var(--rd)]">
          {{ ticket.comments ? __("Order note changed") : __("Order note removed") }}
        </p>

        <ul>
          <li v-for="kotitem in sortedKotItems(ticket)" :key="kotitem.name" class="border-t border-[var(--hair2)] py-2">
            <button
              type="button"
              data-testid="kot-item"
              :aria-pressed="Boolean(kotitem.striked)"
              class="flex min-h-14 w-full items-start gap-3 text-start"
              :class="kotitem.striked ? 'text-[var(--gr)] line-through' : 'text-[var(--t1)]'"
              @click="toggleItemStrikeThrough(kotitem, ticket)"
            >
              <span dir="ltr" class="min-w-[2ch] shrink-0 font-[family-name:var(--m)] text-3xl font-bold tabular-nums">{{ kotitem.qty }}</span>
              <span class="min-w-0 flex-1">
                <span class="block break-words text-2xl font-semibold"><bdi>{{ kotitem.item_name }}</bdi></span>
                <span v-if="kotitem.indicate_course" class="block text-lg font-medium text-[var(--t3)]">{{ kotitem.course }}</span>
                <span v-if="isCancelTicket(ticket)" class="block text-lg font-medium">{{ __("Old Qty = {0}", kotitem.quantity) }}</span>
              </span>
              <span
                data-testid="kot-item-status"
                class="shrink-0 rounded border px-2 py-1 text-base font-bold"
                :class="itemStatusClass(kotitem.state)"
              >{{ itemStatusLabel(kotitem.state) }}</span>
            </button>
            <p v-if="kotitem.comments" dir="auto" class="ms-12 break-words text-xl font-bold text-[var(--t1)]">{{ kotitem.comments }}</p>
            <p v-if="kotitem.note_changed" data-testid="note-changed" class="ms-12 text-xl font-bold text-[var(--rd)]">
              {{ kotitem.comments ? __("Note changed") : __("Note removed") }}
            </p>

            <!-- Cancellation disposition: return-to-stock vs waste -->
            <div v-if="Number(kotitem.cancelled_qty) > 0 && (!kotitem.disposition || kotitem.disposition === 'Pending')" class="mt-2">
              <p v-if="!can_clear_cancelled" data-testid="manager-note" class="text-xl font-semibold text-[var(--t2)]">{{ __("A manager must clear this") }}</p>
              <template v-else-if="asking[rowKey(ticket, kotitem)]">
                <p data-testid="disposition-question" class="mb-2 text-xl font-bold text-[var(--t1)]">{{ dispositionQuestion(ticket, kotitem) }}</p>
                <div class="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    data-testid="disposition-yes"
                    :disabled="saving[rowKey(ticket, kotitem)]"
                    class="min-h-14 rounded-lg bg-[var(--ac)] text-xl font-bold text-[var(--panel)] disabled:opacity-50"
                    @click="resolveDisposition(ticket, kotitem)"
                  >
                    {{ __("Yes") }}
                  </button>
                  <button
                    type="button"
                    data-testid="disposition-no"
                    :disabled="saving[rowKey(ticket, kotitem)]"
                    class="min-h-14 rounded-lg border-2 border-[var(--hair2)] bg-[var(--panel)] text-xl font-bold text-[var(--t1)] disabled:opacity-50"
                    @click="askDisposition(ticket, kotitem, null)"
                  >
                    {{ __("No") }}
                  </button>
                </div>
              </template>
              <div v-else class="flex flex-wrap gap-3">
                <button
                  type="button"
                  class="min-h-14 flex-1 rounded-lg bg-[var(--gr)] px-3 text-lg font-bold text-[var(--panel)]"
                  @click="askDisposition(ticket, kotitem, 'return_to_stock')"
                >
                  {{ __("Return to Stock") }}
                </button>
                <button
                  type="button"
                  class="min-h-14 flex-1 rounded-lg bg-[var(--rd)] px-3 text-lg font-bold text-[var(--panel)]"
                  @click="askDisposition(ticket, kotitem, 'waste')"
                >
                  {{ __("Mark as Wasted") }}
                </button>
              </div>
            </div>
            <p v-else-if="kotitem.disposition && kotitem.disposition !== 'Pending'" class="text-lg font-semibold text-[var(--t2)]">
              {{ __("Disposition: {0}", __(kotitem.disposition)) }}
            </p>
          </li>
        </ul>

        <!-- A cancel ticket cannot be served; its item buttons clear it. -->
        <footer v-if="!isCancelTicket(ticket)">
          <!-- The question takes the Serve button's place, so a double tap serves nothing. -->
          <template v-if="confirming[ticket.name]">
            <p class="flex min-h-16 items-center justify-center text-center text-2xl font-bold text-[var(--t1)]">
              {{ __("Serve this order?") }}
            </p>
            <div class="grid grid-cols-2 gap-4">
              <button
                type="button"
                data-testid="serve-yes"
                class="min-h-16 rounded-lg bg-[var(--gr)] px-3 text-2xl font-bold text-[var(--panel)]"
                @click="serveOrder(ticket)"
              >
                {{ __("Yes, serve") }}
              </button>
              <button
                type="button"
                data-testid="serve-no"
                class="min-h-16 rounded-lg border-2 border-[var(--hair2)] bg-[var(--panel)] px-3 text-2xl font-bold text-[var(--t1)]"
                @click="confirming[ticket.name] = false"
              >
                {{ __("No") }}
              </button>
            </div>
          </template>
          <button
            v-else
            type="button"
            data-testid="serve"
            :disabled="serving[ticket.name]"
            class="min-h-16 w-full rounded-lg bg-[var(--ac)] text-2xl font-bold text-[var(--panel)] disabled:opacity-50"
            @click="confirming[ticket.name] = true"
          >
            {{ serving[ticket.name] ? __("Serving...") : __("Serve") }}
          </button>
        </footer>
      </article>
    </div>
  </div>
</template>

<script>
import { FrappeApp } from "frappe-js-sdk";
import io from "socket.io-client";
import { lang, t } from "../i18n";

let host = window.location.hostname;
let port = window.location.port;
let protocol = window.location.protocol;
let url = port ? `${protocol}//${host}:${port}` : `${protocol}//${host}`;

const FETCH_TIMEOUT_MS = 15000;
const POLL_MS = 30000;
const POLL_WITHOUT_SOCKET_MS = 10000;
const RETRY_MS = 5000;

// Same semantics as POS badges: queued=red, preparing=amber, ready=info(blue), served=green.
const ITEM_STATUS = {
  QUEUED: { label: "Queued", classes: "border-[var(--rd-b)] bg-[var(--rd-t)] text-[var(--rd)]" },
  IN_PREPARATION: { label: "Preparing", classes: "border-[var(--am-b)] bg-[var(--am-t)] text-[var(--am)]" },
  READY: { label: "Ready", classes: "border-[var(--ac-b)] bg-[var(--ac-t)] text-[var(--ac)]" },
  SERVED: { label: "Served", classes: "border-[var(--gr-b)] bg-[var(--gr-t)] text-[var(--gr)]" },
};

// Only English and Arabic have catalogues; an unexpected language tag would throw here.
const clockFormat = new Intl.DateTimeFormat(lang === "ar" ? "ar-u-nu-latn" : "en", {
  hour: "numeric",
  minute: "2-digit",
});

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject({ httpStatus: 0 }), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// One socket for the page. A failed attempt is forgotten so the next fetch retries it.
let socketPromise = null;
async function connectSocket() {
  const response = await fetch("/api/method/ury.ury.api.ury_kot_display.get_site_name", {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  });
  const site = (await response.json()).message.site_name;
  if (!site) throw new Error("Site name is not set");
  return io(`${url}/${site}`, { withCredentials: true });
}
function getSocket() {
  socketPromise ||= connectSocket().catch((error) => {
    console.error("Failed to start live updates:", error);
    socketPromise = null;
    return null;
  });
  return socketPromise;
}

const frappe = new FrappeApp(url);
export default {
  props: ["production"],
  data() {
    return {
      kot: [],
      call: frappe.call(),
      branch: "",
      kot_alert_time: "",
      showAudioAlertMessage: false,
      audio_alert: 0,
      daily_order_number: 0,
      can_clear_cancelled: false,
      lastOkAt: null,
      lostSince: null,
      signedOut: false,
      socketDown: false,
      kotErrorAlert: null,
      actionError: null,
      now: Date.now(),
      // Kept beside the tickets, not on them: every fetch replaces the tickets.
      confirming: {},
      serving: {},
      asking: {},
      saving: {},
    };
  },
  computed: {
    tickets() {
      return this.kot.filter((ticket) => ticket.production === this.production);
    },
  },
  watch: {
    production() {
      this.kot = [];
      this.lastOkAt = null;
      this.lostSince = null;
      this.fetchKOT();
    },
  },
  methods: {
    playAlertSound(path) {
      const audio = new Audio(window.location.origin + path);
      audio.play()?.catch(() => (this.showAudioAlertMessage = true));
    },
    clock(date) {
      return clockFormat.format(date);
    },
    // Never rejects: a failure is shown on screen and retried.
    async fetchKOT() {
      const seq = ++this.fetchSeq;
      clearTimeout(this.pollTimer);
      try {
        const result = await withTimeout(
          this.call.get("ury.ury.api.ury_kot_display.kot_list", { production: this.production }),
          FETCH_TIMEOUT_MS
        );
        if (seq !== this.fetchSeq) return;
        const message = result?.message;
        if (!Array.isArray(message?.KOT)) throw new Error("Unexpected kot_list reply");
        const first = !this.lastOkAt;
        this.branch = message.Branch;
        this.kot_alert_time = message.kot_alert_time;
        this.audio_alert = message.audio_alert;
        this.daily_order_number = message.daily_order_number;
        this.can_clear_cancelled = Boolean(message.can_clear_cancelled);
        message.KOT.forEach(this.prepareTicket);
        this.kot = message.KOT;
        this.lastOkAt = new Date();
        this.lostSince = null;
        this.signedOut = false;
        if (first && this.audio_alert === 1) this.showAudioAlertMessage = true;
        this.updateTimeRemaining();
        this.subscribe();
      } catch (error) {
        if (seq !== this.fetchSeq) return;
        console.error("Failed to fetch KOTs", error);
        this.lostSince ||= new Date();
        this.signedOut = error?.httpStatus === 401 || error?.httpStatus === 403;
      }
      this.schedulePoll();
    },
    schedulePoll() {
      clearTimeout(this.pollTimer);
      if (this.gone) return;
      const wait = this.lostSince ? RETRY_MS : this.socketDown ? POLL_WITHOUT_SOCKET_MS : POLL_MS;
      this.pollTimer = setTimeout(this.fetchKOT, wait);
    },
    // Drops replies that started before a change made here, so it is not undone.
    discardPending() {
      this.fetchSeq++;
      this.schedulePoll();
    },
    async subscribe() {
      const branch = this.branch;
      const channel = `${branch}_${this.production}`;
      if (this.channel === channel) return;
      this.channel = channel;
      const socket = await getSocket();
      if (!socket || this.gone) {
        this.channel = null;
        return;
      }
      this.unsubscribe();
      this.listeners = {
        [`kot_update_${channel}`]: this.onKotUpdate,
        [`kot_error_${channel}`]: this.onKotDelayed,
        connect: this.onSocketUp,
        disconnect: this.onSocketDown,
        connect_error: this.onSocketDown,
      };
      this.socket = socket;
      Object.entries(this.listeners).forEach(([event, handler]) => socket.on(event, handler));
    },
    unsubscribe() {
      Object.entries(this.listeners || {}).forEach(([event, handler]) => this.socket?.off?.(event, handler));
    },
    onSocketUp() {
      if (!this.socketDown) return;
      this.socketDown = false;
      this.fetchKOT();
    },
    onSocketDown() {
      if (this.socketDown) return;
      this.socketDown = true;
      this.schedulePoll();
    },
    onKotUpdate(doc) {
      // Events without a ticket (e.g. table change) only need a reload
      if (!doc.kot) {
        // A changed note sounds the alert like a new ticket does.
        if (doc.audio_file && this.audio_alert === 1) this.playAlertSound(doc.audio_file);
        this.fetchKOT();
        return;
      }
      if (this.audio_alert === 1) this.playAlertSound(doc.audio_file);
      this.prepareTicket(doc.kot);
      this.kot = [doc.kot, ...this.kot.filter((ticket) => ticket.name !== doc.kot.name)];
      this.updateTimeRemaining();
      if (doc.last_kot_time !== null && doc.last_kot_time !== localStorage.getItem("kot_time")) {
        this.fetchKOT();
      } else {
        this.discardPending();
      }
      // Reload so the original ticket shows the reduced quantity.
      if (this.isCancelTicket(doc.kot)) this.reloadTimer = setTimeout(this.fetchKOT, 1500);
      localStorage.setItem("kot_time", doc.kot.time);
    },
    onKotDelayed(doc) {
      // Look up the matching KOT in the local array to get table/order info
      const matching = this.kot.find((ticket) => ticket.name === doc.kot);
      const table = matching?.tableortakeaway;
      this.kotErrorAlert = {
        invoice: doc.invoice,
        tableortakeaway: table ? (table === "Takeaway" ? t("Takeaway") : table) : t("Unknown table"),
        order_no: matching?.order_no || "-",
        timestamp: this.clock(new Date()),
      };
      clearTimeout(this.delayTimer);
      this.delayTimer = setTimeout(this.hideKotErrorAlert, 8000);
    },
    itemStatusLabel(state) {
      return t((ITEM_STATUS[state] || ITEM_STATUS.QUEUED).label);
    },
    itemStatusClass(state) {
      return (ITEM_STATUS[state] || ITEM_STATUS.QUEUED).classes;
    },
    isCancelTicket(kot) {
      return kot.type === "Cancelled" || kot.type === "Partially cancelled";
    },
    orderNumber(ticket) {
      return this.daily_order_number ? ticket.order_no : ticket.invoice.slice(-4);
    },
    ticketName(ticket) {
      const table =
        ticket.tableortakeaway === "Takeaway" ? t("Takeaway") : `${t("Table")} ${ticket.tableortakeaway}`;
      return `${table}, ${t("Order")} ${this.orderNumber(ticket)}`;
    },
    rowKey(ticket, kotitem) {
      return `${ticket.name}_${kotitem.name}`;
    },
    // The SDK's own message is generic English; Frappe sends the reason separately.
    failureReason(error) {
      if (error?.httpStatus === 0) return t("No connection.");
      try {
        const [first] = JSON.parse(error._server_messages);
        const html = JSON.parse(first).message;
        return new DOMParser().parseFromString(html, "text/html").body.textContent;
      } catch {
        return "";
      }
    },
    showFailure(ticket, what, error) {
      this.actionError = { title: `${this.ticketName(ticket)}: ${what}`, message: this.failureReason(error) };
    },
    async serveOrder(kot) {
      if (this.serving[kot.name]) return;
      this.confirming[kot.name] = false;
      this.serving[kot.name] = true;
      this.actionError = null;

      const genIdempotencyKey = () => {
        if (window.crypto && window.crypto.randomUUID) {
          return window.crypto.randomUUID();
        }
        // Fallback for non-secure contexts where crypto.randomUUID is
        // unavailable: still unique enough for a single client action.
        return `${kot.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      };

      try {
        // Drive every KOT item through the real execution-service lifecycle
        // (READY, then SERVED) so the recipe snapshot / stock-authority
        // trigger actually fires. Both transitions are idempotent server-side
        // (a repeated call with a fresh idempotency_key on an item already at
        // or past the target state is a no-op), so it's safe to call
        // mark_item_ready unconditionally even for items a chef already
        // marked ready via the Captain app.
        for (const kotitem of kot.kot_items || []) {
          await this.call.post(
            "ury.ury.api.ury_kot_item_execution_service.mark_item_ready",
            {
              kot_item: kotitem.name,
              idempotency_key: genIdempotencyKey(),
            }
          );
          await this.call.post(
            "ury.ury.api.ury_kot_item_execution_service.serve_item_execution",
            {
              kot_item: kotitem.name,
              idempotency_key: genIdempotencyKey(),
            }
          );
        }
        // Legacy KOT-level bookkeeping (order_status/start_time_serv/
        // production_time) kept as a compatibility shim for consumers that
        // still read those fields directly, now that the execution service
        // above is the source of truth for production/stock-deduction.
        await this.call.post("ury.ury.api.ury_kot_display.serve_kot", {
          name: kot.name,
          time: new Date().toLocaleTimeString(),
        });
      } catch (error) {
        console.error("Failed to serve KOT", error);
        this.showFailure(kot, t("Not served. Try again."), error);
        // The server decides what is left to serve: reload rather than hide the
        // ticket, so only one that is really gone (e.g. cancelled) drops off.
        this.fetchKOT();
        return;
      } finally {
        this.serving[kot.name] = false;
      }
      this.removeTicket(kot);
    },
    removeTicket(kot) {
      this.kot = this.kot.filter((ticket) => ticket.name !== kot.name);
      this.removeAllItemsFromLocalStorage(kot);
      this.discardPending();
    },

    askDisposition(ticket, kotitem, disposition) {
      this.asking[this.rowKey(ticket, kotitem)] = disposition;
    },
    dispositionQuestion(ticket, kotitem) {
      const question =
        this.asking[this.rowKey(ticket, kotitem)] === "return_to_stock"
          ? "Return {0} x {1} to stock?"
          : "Mark {0} x {1} as wasted?";
      return t(question, kotitem.cancelled_qty, kotitem.item_name);
    },
    async resolveDisposition(kot, kotitem) {
      const key = this.rowKey(kot, kotitem);
      const disposition = this.asking[key];
      this.saving[key] = true;
      this.actionError = null;
      try {
        const result = await this.call.post(
          "ury.ury.api.ury_kot_cancellation_service.resolve_cancellation_disposition",
          {
            kot: kot.name,
            item_row_name: kotitem.name,
            disposition: disposition,
            qty: kotitem.cancelled_qty,
          }
        );
        const row = this.kot
          .find((ticket) => ticket.name === kot.name)
          ?.kot_items.find((item) => item.name === kotitem.name);
        if (row) row.disposition = disposition === "return_to_stock" ? "Returned to Stock" : "Wasted";
        if (result.message?.kot_closed) this.removeTicket(kot);
        else this.discardPending();
      } catch (error) {
        console.error(error);
        this.showFailure(kot, t("Failed to resolve item disposition."), error);
      } finally {
        this.saving[key] = false;
        this.asking[key] = null;
      }
    },
    async orderDelayNotify(kot) {
      this.call
        .post("ury.ury.api.ury_kot_notification.order_delay_notification", { id: kot.name })
        .catch((error) => console.error(error));
    },
    toggleItemStrikeThrough(kotitem, kot) {
      kotitem.striked = !kotitem.striked;
      localStorage.setItem(
        `${kot.name}_${kotitem.name}_strike`,
        JSON.stringify(kotitem.striked)
      );
    },

    updateColorandTable(kot, restaurant_table, type, table_takeaway, custom_merged_tables) {
      if (restaurant_table === undefined) {
        kot.tableortakeaway = "Takeaway";
      } else {
        if (table_takeaway == 1) {
          kot.tableortakeaway = "Takeaway";
        } else {
          let label = restaurant_table;
          if (custom_merged_tables) {
            const partners = custom_merged_tables
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean);
            if (partners.length) {
              label = [restaurant_table, ...partners].join(" + ");
            }
          }
          kot.tableortakeaway = label;
        }
      }
      if (type == "Order Modified") {
        kot.color = "bg-[var(--am-t)] border-[var(--am-b)]";
      } else if (type == "Partially cancelled" || type == "Cancelled") {
        kot.color = "bg-[var(--rd-t)] border-[var(--rd-b)]";
      } else if (restaurant_table === undefined || table_takeaway == 1) {
        kot.color = "bg-[var(--ac-t)] border-[var(--ac-b)]";
      } else {
        kot.color = "bg-[var(--panel)] border-[var(--hair2)]";
      }
    },
    prepareTicket(kot) {
      this.updateColorandTable(
        kot,
        kot.restaurant_table,
        kot.type,
        kot.table_takeaway,
        kot.custom_merged_tables
      );
      kot.kot_items.forEach((kotitem) => {
        const savedState = localStorage.getItem(`${kot.name}_${kotitem.name}_strike`);
        if (savedState) {
          kotitem.striked = JSON.parse(savedState);
        }
        this.calculateQty(kotitem, kotitem.quantity, kot.type, kotitem.cancelled_qty);
      });
    },
    calculateQty(kotitem, qty, type, cancelled_qty) {
      // quantity / cancelled_qty are Float fields on URY KOT Items (older
      // payloads may still carry strings) and cancelled_qty is null/absent on rows that never recorded it, so coerce
      // explicitly instead of relying on implicit JS arithmetic (-> NaN).
      const toNum = (v) => {
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : 0;
      };
      const total = toNum(qty);
      kotitem.qty = total;
      if (type == "Partially cancelled" || type == "Cancelled") {
        // Round to the 9 decimal places the Float column stores, which
        // removes binary subtraction residue (0.3 - 0.1) without cutting data.
        kotitem.qty = Math.round((total - toNum(cancelled_qty)) * 1e9) / 1e9;
      }
    },
    removeAllItemsFromLocalStorage(kot) {
      // Get all keys in local storage
      const keys = Object.keys(localStorage);
      // Remove keys that start with `${kot.name}_`
      keys.forEach((key) => {
        if (key.startsWith(`${kot.name}_`)) {
          localStorage.removeItem(key);
        }
      });
    },

    isOverdue(ticket) {
      return Boolean(this.kot_alert_time) && this.calculateTimeRemaining(ticket.creation).totalMinutes >= this.kot_alert_time;
    },
    updateTimeRemaining() {
      this.now = Date.now();
      this.kot.forEach((kot) => {
        const { totalMinutes } = this.calculateTimeRemaining(kot.creation);
        if (totalMinutes === this.kot_alert_time && !this.isCancelTicket(kot) && !this.notified.has(kot.name)) {
          this.notified.add(kot.name);
          this.orderDelayNotify(kot);
        }
      });
    },
    // How long ago the ticket was created ("elapsed", never a countdown).
    // `creation` is "YYYY-MM-DD HH:MM:SS.ffffff"; the date matters because an
    // unserved ticket can stay on screen for days.
    calculateTimeRemaining(creation) {
      if (!creation) return { totalMinutes: 0, label: "0:00" };
      const created = new Date(String(creation).split(".")[0].replace(" ", "T"));

      // Clamp at 0 (e.g. clock skew) so a ticket never shows a negative age.
      const elapsedMs = Math.max(0, this.now - created.getTime());
      const totalMinutes = Math.floor(elapsedMs / 60000);
      const hoursElapsed = Math.floor(totalMinutes / 60);
      const minutesElapsed = totalMinutes % 60;
      const formattedMinutes = String(minutesElapsed).padStart(2, "0");

      // Once overdue, prefix with "+" so "overdue by" is unambiguous at a
      // glance from the plain elapsed reading below the alert threshold —
      // the existing red text colour reinforces this further.
      const isOverdue = this.kot_alert_time && totalMinutes >= this.kot_alert_time;
      const label = isOverdue
        ? `+${hoursElapsed}:${formattedMinutes}`
        : `${hoursElapsed}:${formattedMinutes}`;

      return { totalMinutes, label };
    },
    redirectToLogin() {
      window.location.href = `${window.location.origin}/login?redirect-to=mosaic/${this.production}`;
    },
    hideAudioAlertMessage() {
      this.showAudioAlertMessage = false;
    },
    hideKotErrorAlert() {
      this.kotErrorAlert = null;
    },
    handleOffline() {
      this.lostSince ||= new Date();
      this.schedulePoll();
    },
    handleVisible() {
      if (document.visibilityState === "visible") this.fetchKOT();
    },
    sortedKotItems(kot) {
      return [...kot.kot_items].sort((a, b) => a.serve_priority - b.serve_priority);
    },
  },
  created() {
    // Not reactive: bookkeeping the screen never shows.
    this.fetchSeq = 0;
    this.notified = new Set();
  },
  mounted() {
    window.addEventListener("online", this.fetchKOT);
    window.addEventListener("offline", this.handleOffline);
    window.addEventListener("mosaic:refresh", this.fetchKOT);
    document.addEventListener("visibilitychange", this.handleVisible);
    document.addEventListener("click", this.hideAudioAlertMessage);
    this.fetchKOT();
    this.clockTimer = setInterval(this.updateTimeRemaining, 60000);
  },
  beforeUnmount() {
    this.gone = true;
    this.fetchSeq++;
    clearTimeout(this.pollTimer);
    clearTimeout(this.reloadTimer);
    clearTimeout(this.delayTimer);
    clearInterval(this.clockTimer);
    this.unsubscribe();
    window.removeEventListener("online", this.fetchKOT);
    window.removeEventListener("offline", this.handleOffline);
    window.removeEventListener("mosaic:refresh", this.fetchKOT);
    document.removeEventListener("visibilitychange", this.handleVisible);
    document.removeEventListener("click", this.hideAudioAlertMessage);
  },
};
</script>

