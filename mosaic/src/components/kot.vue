<template>
  <div class="relative font-[family-name:var(--s)]">
    <!-- Everything the cook must not miss stays under the header while scrolling. -->
    <div class="sticky top-[72px] z-30">
      <div
        v-if="lostSince && !signedOut"
        role="alert"
        data-testid="connection-lost"
        class="flex flex-wrap items-center justify-between gap-4 bg-[var(--rd)] px-4 py-3 text-[var(--panel)]"
      >
        <div>
          <p class="text-kds-dish font-bold">
            {{ forbidden ? __("Not permitted") : __("Connection lost since {0}", clock(lostSince)) }}
          </p>
          <p class="text-kds-small font-semibold">
            <span v-if="lastOkAt">{{ __("Orders shown are from {0} and may be out of date.", clock(lastOkAt)) }}</span>
            <span v-else>{{ __("Orders could not be loaded.") }}</span>
            {{ __("Retrying automatically.") }}
          </p>
        </div>
        <button
          type="button"
          class="min-h-touch rounded-lg bg-[var(--panel)] px-8 text-kds-dish font-bold text-[var(--rd)]"
          @click="fetchKOT"
        >
          {{ __("Retry now") }}
        </button>
      </div>

      <p
        v-else-if="socketDown"
        data-testid="live-off"
        class="border-b border-[var(--am-b)] bg-[var(--am-t)] px-4 py-3 text-kds-small font-bold text-[var(--t1)]"
      >
        {{ __("Live updates are off. New orders may be silent.") }}
      </p>

      <div
        v-if="actionError"
        role="alert"
        data-testid="action-error"
        class="flex items-center justify-between gap-4 border-b-4 border-[var(--rd)] bg-[var(--rd-t)] px-4 py-3 text-[var(--rd)]"
      >
        <div class="min-w-0">
          <p class="text-kds-note font-bold">{{ actionError.title }}</p>
          <p v-if="actionError.message" dir="auto" class="text-kds-small font-semibold">{{ actionError.message }}</p>
        </div>
        <button type="button" class="min-h-touch shrink-0 rounded-lg border-2 border-[var(--rd)] px-6 text-kds-note font-bold" @click="actionError = null">
          {{ __("Close") }}
        </button>
      </div>

      <!-- Stays until closed: the server cannot make the ticket, so someone has to ask. -->
      <div
        v-for="notice in noTicket"
        :key="notice.key"
        role="alert"
        data-testid="no-ticket"
        class="flex items-center justify-between gap-4 border-b-4 border-[var(--rd)] bg-[var(--rd-t)] px-4 py-3 text-[var(--rd)]"
      >
        <p class="min-w-0 text-kds-note font-bold">{{ notice.text }}</p>
        <button type="button" class="min-h-touch shrink-0 rounded-lg border-2 border-[var(--rd)] px-6 text-kds-note font-bold" @click="closeNoTicket(notice.key)">
          {{ __("Close") }}
        </button>
      </div>

      <div
        v-if="delayed"
        class="flex items-center justify-between gap-4 border-b-4 border-[var(--rd)] bg-[var(--rd-t)] px-4 py-3 text-[var(--rd)]"
      >
        <p class="min-w-0 text-kds-note font-bold">{{ __("Late order") }}: {{ delayed }}</p>
        <button type="button" class="min-h-touch shrink-0 rounded-lg border-2 border-[var(--rd)] px-6 text-kds-note font-bold" @click="hideKotErrorAlert">
          {{ __("Close") }}
        </button>
      </div>

      <button
        v-if="showAudioAlertMessage"
        type="button"
        class="block min-h-touch w-full border-b border-[var(--am-b)] bg-[var(--am-t)] px-4 text-kds-small font-bold text-[var(--t1)]"
        @click="hideAudioAlertMessage"
      >
        {{ __("Audio notifications disabled. Click anywhere to enable.") }}
      </button>
    </div>

    <!-- "No orders" is only said after a reply that is still current. -->
    <div v-if="tickets.length === 0" class="px-4 py-24 text-center text-kds-empty font-bold">
      <p v-if="lostSince" data-testid="orders-unknown" class="text-[var(--rd)]">
        {{ __("Do not assume the kitchen is clear. Check with the captain.") }}
      </p>
      <p v-else-if="!lastOkAt" class="text-[var(--t2)]">{{ __("Loading orders...") }}</p>
      <div v-else data-testid="no-orders" class="text-[var(--t2)]">
        <p>{{ __("No orders") }}</p>
        <p class="text-kds-small font-semibold">{{ __("Last checked {0}", clock(lastOkAt)) }}</p>
      </div>
    </div>

    <!-- Columns fill top to bottom, oldest first; later tickets wait off the end edge. -->
    <div
      v-else
      ref="board"
      data-testid="board"
      class="columns-[18.5rem] gap-3 overflow-x-auto overflow-y-hidden px-3 pt-3 [column-fill:auto]"
      :style="{ height: `${boardHeight}px` }"
      @scroll.passive="measure"
    >
      <article
        v-for="{ key, ticket, items, index, count } in parts"
        :key="key"
        data-testid="ticket"
        :data-ticket="ticket.name"
        class="mb-3 min-w-0 break-inside-avoid rounded-lg bg-[var(--panel)]"
        :class="isCancelTicket(ticket) ? 'border-4 border-dashed border-[var(--rd)]' : 'border border-[var(--hair2)]'"
      >
        <header data-testid="ticket-title" class="flex flex-wrap items-baseline gap-x-2 rounded-t-md px-3 py-2" :class="titleClass(ticket)">
          <h2 class="max-w-full break-words text-kds-title font-bold">
            <span v-if="ticket.tableortakeaway === 'Takeaway'">{{ __("Takeaway") }}</span>
            <span v-else>{{ __("Table") }} <bdi>{{ ticket.tableortakeaway }}</bdi></span>
          </h2>
          <bdi dir="ltr" class="text-kds-small font-semibold tabular-nums">#{{ orderNumber(ticket) }}</bdi>
          <bdi v-if="count > 1" dir="ltr" data-testid="part" class="text-kds-small font-bold tabular-nums">{{ index }}/{{ count }}</bdi>
          <p data-testid="ticket-age" class="ms-auto text-kds-note font-bold tabular-nums">
            {{ isLate(ticket) ? __("Late, {0}", age(ticket)) : age(ticket) }}
          </p>
          <p v-if="typeLabel(ticket)" data-testid="ticket-type" class="flex w-full items-center gap-2 text-kds-note font-bold">
            <svg v-if="isCancelTicket(ticket)" class="h-7 w-7 shrink-0" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"><path d="M5 5l14 14M19 5 5 19" /></svg>
            {{ typeLabel(ticket) }}
          </p>
          <p v-if="ticket.is_aggregator" class="w-full text-kds-small font-semibold">
            {{ __("Aggregator") }} <bdi>{{ ticket.customer_name }}</bdi><br />
            {{ __("Aggregator ID") }} <bdi>{{ ticket.aggregator_id }}</bdi>
          </p>
        </header>

        <div class="px-3 pb-3">
          <div v-if="index === 1 && (ticket.comments || ticket.order_note_changed)" class="mt-2 rounded bg-[var(--am-t)] p-2 text-kds-note font-bold text-[var(--t1)]">
            <span v-if="ticket.order_note_changed" data-testid="order-note-changed" class="me-2 inline-block rounded border border-[var(--am)] px-2 text-kds-small">{{ ticket.comments ? __("Order note changed") : __("Order note removed") }}</span>
            <bdi class="break-words">{{ ticket.comments }}</bdi>
          </div>

          <ul>
            <li v-for="kotitem in items" :key="kotitem.name" class="border-b border-[var(--hair2)]">
              <button
                type="button"
                data-testid="kot-item"
                :aria-pressed="Boolean(kotitem.striked)"
                class="flex min-h-12 w-full items-start gap-2 py-2 text-start"
                :class="kotitem.striked ? 'text-[var(--gr)]' : 'text-[var(--t1)]'"
                @click="toggleItemStrikeThrough(kotitem, ticket)"
              >
                <span v-if="!isCancelTicket(ticket)" dir="ltr" class="min-w-[1.5ch] shrink-0 text-kds-dish font-bold tabular-nums">{{ kotitem.qty }}</span>
                <span class="flex min-w-0 flex-1 flex-col items-start gap-1">
                  <span class="break-words text-kds-dish font-bold" :class="{ 'line-through': kotitem.striked }"><bdi>{{ kotitem.item_name }}</bdi></span>
                  <span v-if="isCancelTicket(ticket)" data-testid="cancelled-count" class="text-kds-note font-bold text-[var(--rd)]">{{ __("Cancelled: {0} of {1}", Number(kotitem.cancelled_qty), Number(kotitem.quantity)) }}</span>
                  <span
                    v-if="kotitem.comments || kotitem.note_changed"
                    data-testid="note"
                    class="flex flex-col items-start gap-1 self-stretch rounded bg-[var(--am-t)] px-2 py-1 text-kds-note font-bold text-[var(--t1)]"
                  >
                    <span v-if="kotitem.note_changed" data-testid="note-changed" class="rounded border border-[var(--am)] px-2 text-kds-small">{{ kotitem.comments ? __("Note changed") : __("Note removed") }}</span>
                    <bdi class="break-words">{{ kotitem.comments }}</bdi>
                  </span>
                  <span v-if="kotitem.indicate_course" class="text-kds-small font-semibold text-[var(--t2)]">{{ kotitem.course }}</span>
                  <!-- Waiting is the normal state and has no mark. Under the name, so the word has room. -->
                  <span
                    v-if="!isCancelTicket(ticket) && kotitem.state && kotitem.state !== 'QUEUED'"
                    data-testid="kot-item-status"
                    class="flex items-center gap-1 rounded border px-2 text-kds-small font-bold"
                    :class="itemStatusClass(kotitem.state)"
                  >
                    <svg class="h-6 w-6 shrink-0" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path :d="itemStatusIcon(kotitem.state)" /></svg>
                    {{ itemStatusLabel(kotitem.state) }}
                  </span>
                </span>
              </button>

              <!-- Cancellation disposition: return-to-stock vs waste -->
              <div v-if="Number(kotitem.cancelled_qty) > 0 && (!kotitem.disposition || kotitem.disposition === 'Pending')" class="my-2">
                <p v-if="!can_clear_cancelled" data-testid="manager-note" class="text-kds-small font-semibold text-[var(--t2)]">{{ __("A manager must clear this") }}</p>
                <template v-else-if="asking[rowKey(ticket, kotitem)]">
                  <p data-testid="disposition-question" class="mb-2 text-kds-note font-bold text-[var(--t1)]">{{ dispositionQuestion(ticket, kotitem) }}</p>
                  <div class="flex flex-col gap-4">
                    <button
                      type="button"
                      data-testid="disposition-yes"
                      :disabled="saving[rowKey(ticket, kotitem)]"
                      class="min-h-touch rounded-lg text-kds-dish font-bold bg-[var(--t1)] text-[var(--panel)] disabled:opacity-50"
                      @click="resolveDisposition(ticket, kotitem)"
                    >
                      {{ asking[rowKey(ticket, kotitem)] === "waste" ? __("Yes, wasted") : __("Yes, back to stock") }}
                    </button>
                    <button
                      type="button"
                      data-testid="disposition-no"
                      :disabled="saving[rowKey(ticket, kotitem)]"
                      class="min-h-touch rounded-lg text-kds-dish font-bold border-2 border-[var(--t1)] bg-[var(--panel)] text-[var(--t1)] disabled:opacity-50"
                      @click="askDisposition(ticket, kotitem, null)"
                    >
                      {{ __("No") }}
                    </button>
                  </div>
                </template>
                <div v-else class="flex flex-col gap-4">
                  <button type="button" data-testid="to-stock" class="min-h-touch rounded-lg text-kds-dish font-bold border-2 border-[var(--t1)] bg-[var(--panel)] text-[var(--t1)] whitespace-nowrap" @click="askDisposition(ticket, kotitem, 'return_to_stock')">
                    {{ __("Back to stock") }}
                  </button>
                  <button type="button" data-testid="to-waste" class="min-h-touch rounded-lg text-kds-dish font-bold border-2 border-[var(--t1)] bg-[var(--panel)] text-[var(--t1)] whitespace-nowrap" @click="askDisposition(ticket, kotitem, 'waste')">
                    {{ __("Wasted") }}
                  </button>
                </div>
              </div>
              <p v-else-if="kotitem.disposition && kotitem.disposition !== 'Pending'" class="text-kds-small font-semibold text-[var(--t2)]">
                {{ kotitem.disposition === "Wasted" ? __("Wasted") : __("Back to stock") }}
              </p>
            </li>
          </ul>

          <!-- A cancel ticket cannot be served; its item buttons clear it. -->
          <footer v-if="!isCancelTicket(ticket) && index === count" class="pt-2">
            <!-- The question takes the button's place; a tap right after it opens is ignored. -->
            <div v-if="confirming[ticket.name]" role="group" :aria-label="__('Serve {0}?', shortName(ticket))" class="flex gap-3">
              <button type="button" data-testid="serve-no" class="min-h-touch rounded-lg text-kds-dish font-bold border-2 border-[var(--t1)] bg-[var(--panel)] text-[var(--t1)] w-20 shrink-0" @click="confirming[ticket.name] = 0">
                {{ __("No") }}
              </button>
              <button type="button" data-testid="serve-yes" class="min-h-touch rounded-lg text-kds-dish font-bold bg-[var(--t1)] text-[var(--panel)] min-w-0 flex-1 px-2" @click="confirmServe(ticket)">
                {{ __("Yes, serve {0}", shortName(ticket)) }}
              </button>
            </div>
            <button
              v-else
              type="button"
              data-testid="serve"
              :disabled="serving[ticket.name]"
              class="min-h-touch rounded-lg text-kds-dish font-bold w-full break-words px-3 disabled:opacity-50"
              :class="allReady(ticket) ? 'bg-[var(--t1)] text-[var(--panel)]' : 'border-2 border-[var(--t1)] bg-[var(--panel)] text-[var(--t1)]'"
              @click="confirming[ticket.name] = Date.now()"
            >
              {{ serving[ticket.name] ? __("Serving...") : __("Serve {0}", shortName(ticket)) }}
            </button>
          </footer>
        </div>
      </article>
    </div>

    <div v-if="showModal" data-testid="login-modal" role="dialog" aria-modal="true" class="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div class="absolute inset-0 bg-[var(--t1)] opacity-40"></div>
      <div class="relative w-full max-w-lg rounded-lg border border-[var(--hair)] bg-[var(--panel)] p-6">
        <p class="text-kds-title font-bold text-[var(--t1)]">{{ __("Not permitted") }}</p>
        <p class="mt-4 text-kds-note font-semibold text-[var(--t2)]">{{ __("Log in to access this page.") }}</p>
        <button type="button" class="min-h-touch rounded-lg text-kds-dish font-bold bg-[var(--t1)] text-[var(--panel)] mt-6 w-full" @click="showModal = false; redirectToLogin()">
          {{ __("Log in") }}
        </button>
      </div>
    </div>
  </div>
</template>

<script>
import { FrappeApp } from "frappe-js-sdk";
import io from "socket.io-client";
import { isRTL, t } from "../i18n";
import { clock, kitchenStatus } from "../composables/kitchenStatus";

let host = window.location.hostname;
let port = window.location.port;
let protocol = window.location.protocol;
let url = port ? `${protocol}//${host}:${port}` : `${protocol}//${host}`;

const FETCH_TIMEOUT_MS = 15000;
const POLL_MS = 30000;
const POLL_WITHOUT_SOCKET_MS = 10000;
const RETRY_MS = 5000;
// Answers that say the server could not take the request just now.
const BUSY_STATUS = [429, 502, 503, 504];
const BUSY_ERRORS = ["QueryTimeoutError", "QueryDeadlockError", "TimestampMismatchError"];
const SERVE_FAILED = {
  retry: "Not served. Try again.",
  role: "Not served. Your role may not serve orders from this screen.",
  refused: "Not served. You are not allowed to serve.",
  failed: "Not served.",
};
const SAVE_FAILED = {
  retry: "Not saved. Try again.",
  role: "Not saved. You are not allowed to do this.",
  refused: "Not saved. You are not allowed to do this.",
  failed: "Not saved.",
};

// Waiting work is normal, so it is quiet. Red is kept for late, cancelled and failed.
const ITEM_STATUS = {
  QUEUED: { label: "Queued", classes: "" },
  IN_PREPARATION: { label: "Preparing", icon: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18", classes: "border-[var(--am-b)] bg-[var(--am-t)] text-[var(--am)]" },
  READY: { label: "Ready", icon: "m5 12 5 5 9-10", classes: "border-[var(--gr-b)] bg-[var(--gr-t)] text-[var(--gr)]" },
  SERVED: { label: "Served", icon: "m2 13 4 4 8-9m-2 9 9-10", classes: "border-[var(--gr-b)] bg-[var(--gr-t)] text-[var(--gr)]" },
};

// A tap this soon after the question opened is the second half of a double tap.
const CONFIRM_ARM_MS = 600;
// Heights in px, to decide where a long ticket continues in the next column.
const PART_CHROME = 180; // title, Serve and margins
const DISH_LINE = 32;
const DISH_ROW = 49;
const NOTE_LINE = 28;
const STATUS_LINE = 34;
const CANCEL_CHOICE = 190;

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
      forbidden: false,
      showModal: false,
      loggeduser: "",
      kot_channel: "",
      kot_error_channel: "",
      boardHeight: 600,
      socketDown: false,
      kotErrorAlert: null,
      noTicket: [],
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
    // Oldest first; the server sends newest first.
    tickets() {
      return this.kot
        .filter((ticket) => ticket.production === this.production)
        .sort((a, b) => String(a.creation).localeCompare(String(b.creation)));
    },
    // A ticket taller than a column continues in the next one under the same title.
    parts() {
      const room = Math.max(this.boardHeight - PART_CHROME, 200);
      return this.tickets.flatMap((ticket) => {
        const groups = [[]];
        let used = 0;
        this.sortedKotItems(ticket).forEach((kotitem) => {
          const height = this.rowHeight(ticket, kotitem);
          if (used && used + height > room) {
            groups.push([]);
            used = 0;
          }
          groups[groups.length - 1].push(kotitem);
          used += height;
        });
        return groups.map((items, i) => ({
          key: `${ticket.name}:${i}`,
          ticket,
          items,
          index: i + 1,
          count: groups.length,
        }));
      });
    },
    knownOrders() {
      return this.lastOkAt ? this.tickets.length : null;
    },
    status() {
      if (this.lostSince) return "lost";
      if (this.socketDown) return "off";
      return this.lastOkAt ? "live" : "";
    },
    delayed() {
      const alert = this.kotErrorAlert;
      if (!alert) return "";
      const ticket = this.kot.find((item) => item.name === alert.kot);
      if (ticket) return this.ticketName(ticket);
      return this.daily_order_number ? t("Unknown table") : `#${String(alert.invoice).slice(-4)}`;
    },
  },
  watch: {
    status: {
      immediate: true,
      handler(state) {
        kitchenStatus.state = state;
      },
    },
    // Unknown until a reply has arrived: "0" would read as an empty kitchen.
    knownOrders: {
      immediate: true,
      handler(count) {
        kitchenStatus.orders = count;
      },
    },
    production() {
      this.kot = [];
      this.noTicket = [];
      this.toldNoTicket.clear();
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
    clock,
    auth() {
      return new Promise((resolve, reject) => {
        const auth = frappe.auth();
        auth
          .getLoggedInUser()
          .then((user) => {
            // Some servers answer 200 with "Guest" rather than refusing.
            if (user === "Guest") return reject({ httpStatus: 403 });
            this.loggeduser = user;
            resolve();
          })
          .catch(reject);
      });
    },
    isRefusal(error) {
      return error?.httpStatus === 401 || error?.httpStatus === 403;
    },
    // Only asked after a refusal: signed out, or signed in without the right?
    async isSignedOut() {
      this.loggeduser = "";
      try {
        await withTimeout(this.auth(), FETCH_TIMEOUT_MS);
        return false;
      } catch (error) {
        return this.isRefusal(error);
      }
    },
    // Never rejects: a failure is shown on screen and retried.
    async fetchKOT() {
      const seq = ++this.fetchSeq;
      clearTimeout(this.pollTimer);
      try {
        if (!this.loggeduser) await withTimeout(this.auth(), FETCH_TIMEOUT_MS);
        if (seq !== this.fetchSeq) return;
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
        this.forbidden = false;
        this.showModal = false;
        this.kot_channel = `kot_update_${this.branch}_${this.production}`;
        this.kot_error_channel = `kot_error_${this.branch}_${this.production}`;
        if (first && this.audio_alert === 1) this.showAudioAlertMessage = true;
        this.updateTimeRemaining();
        this.subscribe();
      } catch (error) {
        if (seq !== this.fetchSeq) return;
        console.error("Failed to fetch KOTs", error);
        const signedOut = this.isRefusal(error) && (await this.isSignedOut());
        if (seq !== this.fetchSeq) return;
        this.lostSince ||= new Date();
        this.signedOut = signedOut;
        this.showModal = signedOut;
        this.forbidden = this.isRefusal(error) && !signedOut;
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
      const channel = this.kot_channel;
      const errorChannel = this.kot_error_channel;
      if (this.subscribed === channel) return;
      this.subscribed = channel;
      const socket = await getSocket();
      if (!socket || this.gone) {
        this.subscribed = null;
        return;
      }
      this.unsubscribe();
      this.listeners = {
        [channel]: this.onKotUpdate,
        [errorChannel]: this.onKotDelayed,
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
      if (doc.failed) return this.onNoTicket(doc);
      this.kotErrorAlert = { kot: doc.kot, invoice: doc.invoice };
      clearTimeout(this.delayTimer);
      this.delayTimer = setTimeout(this.hideKotErrorAlert, 8000);
    },
    // Sent again on every run while it keeps failing: once for a bill and unit.
    onNoTicket({ invoice, production, restaurant_table: table }) {
      const key = `${invoice}:${production}`;
      if (this.toldNoTicket.has(key)) return;
      this.toldNoTicket.add(key);
      // Isolated, or Arabic moves the name's digits and dashes about.
      const name = (value) => (isRTL ? `\u2068${value}\u2069` : value);
      const text = table
        ? t("No kitchen ticket could be made for table {0}. Ask the till for the order.", name(table))
        : t("No kitchen ticket could be made for bill {0}. Ask the till for the order.", name(invoice));
      this.noTicket.push({ key, production, text });
    },
    closeNoTicket(key) {
      this.noTicket = this.noTicket.filter((notice) => notice.key !== key);
    },
    itemStatusLabel(state) {
      return t((ITEM_STATUS[state] || ITEM_STATUS.QUEUED).label);
    },
    itemStatusIcon(state) {
      return ITEM_STATUS[state]?.icon;
    },
    rowHeight(ticket, kotitem) {
      const lines = (text, width) => Math.max(1, Math.ceil(String(text || "").length / width));
      let height = DISH_ROW + (lines(kotitem.item_name, 16) - 1) * DISH_LINE;
      if (kotitem.comments || kotitem.note_changed) {
        height += 16 + lines(kotitem.comments, 20) * NOTE_LINE + (kotitem.note_changed ? NOTE_LINE : 0);
      }
      if (this.isCancelTicket(ticket)) height += CANCEL_CHOICE;
      else if (kotitem.state && kotitem.state !== "QUEUED") height += STATUS_LINE;
      return height;
    },
    // The board takes the rest of the screen; what does not fit is counted in the header.
    measure() {
      const board = this.$refs.board;
      if (!board) {
        kitchenStatus.hidden = 0;
        kitchenStatus.lateHidden = "";
        return;
      }
      const box = board.getBoundingClientRect();
      const height = Math.max(Math.floor(window.innerHeight - box.top - window.scrollY), 320);
      if (height !== this.boardHeight) this.boardHeight = height;
      const hidden = new Set(
        [...board.querySelectorAll("[data-ticket]")]
          .filter((card) => {
            const rect = card.getBoundingClientRect();
            return rect.right > box.right + 1 || rect.left < box.left - 1;
          })
          .map((card) => card.dataset.ticket)
      );
      kitchenStatus.hidden = hidden.size;
      const late = this.tickets.filter((ticket) => hidden.has(ticket.name) && this.isLate(ticket)).map(this.shortName);
      // The header has room for two names; the rest are counted.
      kitchenStatus.lateHidden = late.slice(0, 2).join(", ") + (late.length > 2 ? ` +${late.length - 2}` : "");
    },
    // Shows the next columns; from the last ones, goes back to the oldest.
    showMore() {
      const board = this.$refs.board;
      if (!board) return;
      const pitch = (board.querySelector("[data-ticket]")?.offsetWidth || board.clientWidth) + 12;
      const page = Math.max(1, Math.floor(board.clientWidth / pitch)) * pitch;
      const atEnd = Math.abs(board.scrollLeft) + board.clientWidth >= board.scrollWidth - 4;
      if (atEnd) board.scrollTo?.({ left: 0 });
      else board.scrollBy?.({ left: isRTL ? -page : page });
    },
    itemStatusClass(state) {
      return (ITEM_STATUS[state] || ITEM_STATUS.QUEUED).classes;
    },
    isCancelTicket(kot) {
      return kot.type === "Cancelled" || kot.type === "Partially cancelled";
    },
    typeLabel(ticket) {
      if (ticket.type === "New Order") return "";
      if (ticket.type === "Duplicate") return t("Repeat ticket. Check with the captain.");
      return t(ticket.type === "Order Modified" ? "Order changed" : ticket.type);
    },
    // Late is a solid red title. Cancelled is a dashed red frame, a pale title and a cross,
    // so the two differ before a word is read. Changed or repeated is amber.
    titleClass(ticket) {
      if (this.isCancelTicket(ticket)) return "bg-[var(--rd-t)] text-[var(--rd)]";
      if (this.isLate(ticket)) return "bg-[var(--rd)] text-[var(--panel)]";
      if (ticket.type !== "New Order") return "bg-[var(--am-b)] text-[var(--t1)]";
      return "text-[var(--t1)]";
    },
    allReady(ticket) {
      return ticket.kot_items.every((item) => item.state === "READY" || item.state === "SERVED");
    },
    shortName(ticket) {
      // Two takeaways share a title, so they go by their number.
      if (ticket.tableortakeaway !== "Takeaway") return ticket.tableortakeaway;
      const number = `#${this.orderNumber(ticket)}`;
      // Isolated, or Arabic moves the # to the other end.
      return isRTL ? `\u2066${number}\u2069` : number;
    },
    age(ticket) {
      return this.calculateTimeRemaining(ticket.creation).label;
    },
    confirmServe(ticket) {
      if (Date.now() - this.confirming[ticket.name] < CONFIRM_ARM_MS) return;
      this.serveOrder(ticket);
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
    serverReason(error) {
      try {
        const [first] = JSON.parse(error._server_messages);
        const html = JSON.parse(first).message;
        return new DOMParser().parseFromString(html, "text/html").body.textContent;
      } catch {
        return "";
      }
    },
    // The server answered that this user may not: trying again will not help.
    isRefusal(error) {
      return error?.httpStatus === 403 || error?.exc_type === "PermissionError";
    },
    isBusy(error) {
      return BUSY_STATUS.includes(error?.httpStatus) || BUSY_ERRORS.includes(error?.exc_type);
    },
    // "Try again" is offered only when the same tap could work a moment later.
    failure(error, texts) {
      if (error?.httpStatus === 0) return { what: texts.retry, message: "No connection." };
      if (this.isBusy(error)) return { what: texts.retry, message: "The server is busy." };
      // The kitchen's role check: say who can, not the server's wording.
      if (error?.role_refused) return { what: texts.role, message: "A chef, a production manager or a URY manager can." };
      return {
        what: this.isRefusal(error) ? texts.refused : texts.failed,
        reason: this.serverReason(error),
        message: "Tell a manager.",
      };
    },
    showFailure(ticket, texts, error) {
      const { what, message, reason } = this.failure(error, texts);
      this.actionError = { title: `${this.ticketName(ticket)}: ${t(what)}`, message: reason || t(message) };
    },
    async serveOrder(kot) {
      if (this.serving[kot.name]) return;
      this.confirming[kot.name] = 0;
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
        this.showFailure(kot, SERVE_FAILED, error);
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
        this.showFailure(kot, SAVE_FAILED, error);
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

    updateTable(kot, restaurant_table, table_takeaway, custom_merged_tables) {
      // No table (the server sends null) or a packed order. The ticket does not say whether it goes out for
      // delivery, so both read Takeaway.
      if (!restaurant_table || table_takeaway == 1) {
        kot.tableortakeaway = "Takeaway";
        return;
      }
      const partners = (custom_merged_tables || "")
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      kot.tableortakeaway = [restaurant_table, ...partners].join(" + ");
    },
    prepareTicket(kot) {
      this.updateTable(
        kot,
        kot.restaurant_table,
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

    isLate(ticket) {
      if (this.isCancelTicket(ticket) || !this.kot_alert_time) return false;
      return this.calculateTimeRemaining(ticket.creation).totalMinutes >= this.kot_alert_time;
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
      // Always with a unit: "0:04" reads as four seconds.
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      const label = hours ? t("{0} h {1}", hours, String(minutes).padStart(2, "0")) : t("{0} min", minutes);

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
    this.toldNoTicket = new Set();
  },
  mounted() {
    window.addEventListener("online", this.fetchKOT);
    window.addEventListener("resize", this.measure);
    window.addEventListener("mosaic:more", this.showMore);
    window.addEventListener("offline", this.handleOffline);
    window.addEventListener("mosaic:refresh", this.fetchKOT);
    document.addEventListener("visibilitychange", this.handleVisible);
    document.addEventListener("click", this.hideAudioAlertMessage);
    this.fetchKOT();
    this.clockTimer = setInterval(this.updateTimeRemaining, 60000);
    this.measure();
  },
  updated() {
    this.measure();
  },
  beforeUnmount() {
    this.gone = true;
    kitchenStatus.state = "";
    kitchenStatus.hidden = 0;
    this.fetchSeq++;
    clearTimeout(this.pollTimer);
    clearTimeout(this.reloadTimer);
    clearTimeout(this.delayTimer);
    clearInterval(this.clockTimer);
    this.unsubscribe();
    window.removeEventListener("online", this.fetchKOT);
    window.removeEventListener("resize", this.measure);
    window.removeEventListener("mosaic:more", this.showMore);
    window.removeEventListener("offline", this.handleOffline);
    window.removeEventListener("mosaic:refresh", this.fetchKOT);
    document.removeEventListener("visibilitychange", this.handleVisible);
    document.removeEventListener("click", this.hideAudioAlertMessage);
  },
};
</script>

