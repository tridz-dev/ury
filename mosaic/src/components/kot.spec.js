import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { kitchenStatus } from "../composables/kitchenStatus";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), user: vi.fn(), listeners: {} }));

vi.mock("frappe-js-sdk", () => ({
  FrappeApp: class {
    auth() {
      return { getLoggedInUser: api.user };
    }
    call() {
      return { get: api.get, post: api.post };
    }
  },
}));
vi.mock("socket.io-client", () => ({
  default: () => ({ on: (event, handler) => (api.listeners[event] = handler) }),
}));
enableAutoUnmount(afterEach);
// Braces: a returned mock would be run as a clean-up.
beforeEach(() => {
  api.user.mockReset().mockResolvedValue("manager@example.com");
});

const RESOLVE = "ury.ury.api.ury_kot_cancellation_service.resolve_cancellation_disposition";

const item = (name, extra = {}) => ({
  name,
  item_name: "Chicken Biryani",
  quantity: 3,
  cancelled_qty: 1,
  disposition: "Pending",
  ...extra,
});
const ticket = (type, kot_items) => ({
  name: "CNCL-1",
  type,
  production: "Kitchen",
  invoice: "INV-3165",
  time: "12:00:00",
  kot_items,
});

async function mountKot(kots, can_clear_cancelled = true) {
  api.get.mockResolvedValue({
    message: { KOT: kots, Branch: "URY", audio_alert: 0, can_clear_cancelled },
  });
  const { default: Kot } = await import("./kot.vue");
  const wrapper = mount(Kot, { props: { production: "Kitchen" } });
  await flushPromises();
  return wrapper;
}
const button = (wrapper, text) => wrapper.findAll("button").find((b) => b.text() === text);

describe("cancel tickets on the kitchen screen", () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({ json: async () => ({ message: { site_name: "test" } }) });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    api.get.mockReset();
    api.post.mockReset();
  });

  it("has no Confirm and no Serve button", async () => {
    const wrapper = await mountKot([ticket("Partially cancelled", [item("R1")])]);

    expect(button(wrapper, "Confirm")).toBeUndefined();
    expect(wrapper.find('[data-testid="serve"]').exists()).toBe(false);
  });

  it("shows a note instead of the buttons to a non-manager", async () => {
    const wrapper = await mountKot([ticket("Partially cancelled", [item("R1")])], false);

    expect(wrapper.find('[data-testid="manager-note"]').text()).toBe("A manager must clear this");
    expect(button(wrapper, "Back to stock")).toBeUndefined();
    expect(button(wrapper, "Wasted")).toBeUndefined();
  });

  it("asks before saving, and No saves nothing", async () => {
    const wrapper = await mountKot([ticket("Partially cancelled", [item("R1")])]);
    await button(wrapper, "Back to stock").trigger("click");

    expect(wrapper.find('[data-testid="disposition-question"]').text()).toBe(
      "Return 1 x Chicken Biryani to stock?"
    );
    await wrapper.find('[data-testid="disposition-no"]').trigger("click");

    expect(api.post).not.toHaveBeenCalled();
    expect(button(wrapper, "Back to stock")).toBeDefined();
  });

  it("removes the ticket once the server closes it", async () => {
    api.post.mockResolvedValue({ message: { kot_closed: true } });
    const wrapper = await mountKot([ticket("Cancelled", [item("R1")])]);
    await button(wrapper, "Wasted").trigger("click");
    await wrapper.find('[data-testid="disposition-yes"]').trigger("click");
    await flushPromises();

    expect(api.post).toHaveBeenCalledWith(RESOLVE, {
      kot: "CNCL-1",
      item_row_name: "R1",
      disposition: "waste",
      qty: 1,
    });
    expect(wrapper.text()).not.toContain("Chicken Biryani");
  });

  it("keeps the ticket while another item is undecided", async () => {
    api.post.mockResolvedValue({ message: { kot_closed: false } });
    const wrapper = await mountKot([ticket("Cancelled", [item("R1"), item("R2", { item_name: "Naan" })])]);
    await button(wrapper, "Back to stock").trigger("click");
    await wrapper.find('[data-testid="disposition-yes"]').trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Naan");
    expect(button(wrapper, "Back to stock")).toBeDefined();
  });

  it("keeps the ticket and its buttons when saving fails", async () => {
    api.post.mockRejectedValue({
      message: "There was an error.",
      _server_messages: JSON.stringify([JSON.stringify({ message: "<b>Salad</b> is not allowed" })]),
    });
    const wrapper = await mountKot([ticket("Partially cancelled", [item("R1")])]);
    await button(wrapper, "Wasted").trigger("click");
    await wrapper.find('[data-testid="disposition-yes"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-testid="action-error"]').text()).toContain("Salad is not allowed");
    expect(button(wrapper, "Wasted")).toBeDefined();
  });
});

const SERVE = "ury.ury.api.ury_kot_display.serve_kot";
const find = (wrapper, id) => wrapper.find(`[data-testid="${id}"]`);
const order = (extra = {}) => ({ ...ticket("New Order", [item("R1", { cancelled_qty: 0 })]), ...extra });
const reply = (KOT, extra = {}) => ({ message: { KOT, Branch: "URY", audio_alert: 0, ...extra } });

// Past the moment in which a second tap counts as part of a double tap.
const later = () => vi.spyOn(Date, "now").mockReturnValue(new Date().getTime() + 1000);

async function serve(wrapper) {
  await find(wrapper, "serve").trigger("click");
  const clock = later();
  await find(wrapper, "serve-yes").trigger("click");
  clock.mockRestore();
  await flushPromises();
}

function quiet() {
  global.fetch = vi.fn().mockResolvedValue({ json: async () => ({ message: { site_name: "test" } }) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  api.get.mockReset();
  api.post.mockReset();
  localStorage.clear();
}

describe("serving a ticket", () => {
  beforeEach(quiet);

  it("has a visible Serve button that asks once before anything is sent", async () => {
    const wrapper = await mountKot([order()]);
    await find(wrapper, "serve").trigger("click");
    expect(find(wrapper, "serve-yes").text()).toBe("Yes, serve #3165");

    await find(wrapper, "serve-no").trigger("click");

    expect(api.post).not.toHaveBeenCalled();
    expect(find(wrapper, "serve").exists()).toBe(true);
  });

  it("removes the ticket after the server has served it", async () => {
    api.post.mockResolvedValue({ message: {} });
    const wrapper = await mountKot([order()]);
    await serve(wrapper);

    expect(api.post.mock.calls.map(([method]) => method.split(".").pop())).toEqual([
      "mark_item_ready",
      "serve_item_execution",
      "serve_kot",
    ]);
    expect(find(wrapper, "ticket").exists()).toBe(false);
  });

  it("cannot be sent twice", async () => {
    api.post.mockReturnValue(new Promise(() => {}));
    const wrapper = await mountKot([order()]);
    await serve(wrapper);

    expect(find(wrapper, "serve").attributes("disabled")).toBeDefined();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("keeps the ticket and says why when serving fails", async () => {
    api.post.mockRejectedValue({ httpStatus: 0, message: "Network Error" });
    const wrapper = await mountKot([order()]);
    await serve(wrapper);

    expect(find(wrapper, "action-error").text()).toContain("Takeaway, Order 3165");
    expect(find(wrapper, "action-error").text()).toContain("Not served. Try again.");
    expect(find(wrapper, "action-error").text()).toContain("No connection.");
    expect(wrapper.text()).toContain("Chicken Biryani");
    expect(find(wrapper, "serve").attributes("disabled")).toBeUndefined();
  });

  it("says when the user may not serve, instead of asking to try again", async () => {
    api.post.mockRejectedValue({ httpStatus: 403, exc_type: "PermissionError" });
    const wrapper = await mountKot([order()]);
    await serve(wrapper);

    expect(find(wrapper, "action-error").text()).toContain("Not served. You are not allowed to serve.");
    expect(find(wrapper, "action-error").text()).not.toContain("Try again");
  });

  // Bodies as a real server sent them (developer mode off), with the status the SDK adds.
  const CASHIER = { httpStatus: 417, ...{"reason_code": "NOT_PERMITTED", "role_refused": true, "exc_type": "ItemExecutionError", "_server_messages": "[\"{\\\"message\\\":\\\"User is not permitted to execute KOT items\\\",\\\"as_table\\\":false,\\\"title\\\":\\\"Message\\\"}\"]"} };
  const CANCELLED = { httpStatus: 417, ...{"reason_code": "INVALID_EXECUTION_TRANSITION", "exc_type": "ItemExecutionError", "_server_messages": "[\"{\\\"message\\\":\\\"KOT has been cancelled and cannot be served\\\",\\\"as_table\\\":false,\\\"title\\\":\\\"Message\\\"}\"]"} };

  it("tells a cashier who can serve, and does not ask to try again", async () => {
    api.post.mockRejectedValue(CASHIER);
    const wrapper = await mountKot([order()]);
    await serve(wrapper);

    const text = find(wrapper, "action-error").text();
    expect(text).toContain("Not served. Your role may not serve orders from this screen.");
    expect(text).toContain("A chef, a production manager or a URY manager can.");
    expect(text).not.toContain("Try again");
  });

  it("shows the server's reason when another tap cannot help", async () => {
    api.post.mockRejectedValue(CANCELLED);
    const wrapper = await mountKot([order()]);
    await serve(wrapper);

    const text = find(wrapper, "action-error").text();
    expect(text).toContain("KOT has been cancelled and cannot be served");
    expect(text).not.toContain("Try again");
  });

  it.each([
    [{ httpStatus: 503 }],
    [{ httpStatus: 429 }],
    [{ httpStatus: 500, exc_type: "QueryDeadlockError" }],
  ])("asks to try again when the server is busy: %o", async (error) => {
    api.post.mockRejectedValue(error);
    const wrapper = await mountKot([order()]);
    await serve(wrapper);

    expect(find(wrapper, "action-error").text()).toContain("Not served. Try again.");
    expect(find(wrapper, "action-error").text()).toContain("The server is busy.");
  });

  it.each([[{ httpStatus: 417, exc_type: "ItemExecutionError" }], [{ httpStatus: 500 }]])(
    "does not promise that trying again helps when no reason came: %o",
    async (error) => {
      api.post.mockRejectedValue(error);
      const wrapper = await mountKot([order()]);
      await serve(wrapper);

      expect(find(wrapper, "action-error").text()).toContain("Not served.");
      expect(find(wrapper, "action-error").text()).toContain("Tell a manager.");
      expect(find(wrapper, "action-error").text()).not.toContain("Try again");
    }
  );

  it.each([null, "", undefined])("reads Takeaway for a ticket whose table is %o", async (restaurant_table) => {
    const wrapper = await mountKot([order({ restaurant_table })]);

    expect(wrapper.find("h2").text()).toBe("Takeaway");
    expect(find(wrapper, "serve").text()).toBe("Serve #3165");
  });

  it("is not undone by a reply requested before it", async () => {
    api.post.mockResolvedValue({ message: {} });
    const wrapper = await mountKot([order()]);
    let answer;
    api.get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    wrapper.vm.fetchKOT();
    await serve(wrapper);
    expect(api.post).toHaveBeenLastCalledWith(SERVE, expect.anything());

    answer(reply([order()]));
    await flushPromises();

    expect(find(wrapper, "ticket").exists()).toBe(false);
  });

  it("keeps the open question while the tickets refresh", async () => {
    const wrapper = await mountKot([order()]);
    await find(wrapper, "serve").trigger("click");
    api.get.mockResolvedValue(reply([order()]));
    await wrapper.vm.fetchKOT();

    expect(find(wrapper, "serve-yes").exists()).toBe(true);
  });
});

describe("reading the board from across the kitchen", () => {
  beforeEach(quiet);
  const ago = (minutes) => {
    const date = new Date(Date.now() - minutes * 60000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  };
  const title = (wrapper) => find(wrapper, "ticket-title").classes();

  it("ignores the second half of a double tap on Serve", async () => {
    const wrapper = await mountKot([order()]);
    await find(wrapper, "serve").trigger("click");
    await find(wrapper, "serve-yes").trigger("click");
    await flushPromises();

    expect(api.post).not.toHaveBeenCalled();
  });

  it("puts the oldest ticket first", async () => {
    const wrapper = await mountKot([
      order({ name: "NEW", invoice: "INV-0002", creation: ago(1) }),
      order({ name: "OLD", invoice: "INV-0001", creation: ago(9) }),
    ]);

    expect(wrapper.findAll('[data-testid="ticket-age"]').map((age) => age.text())).toEqual(["9 min", "1 min"]);
  });

  it("colours a title red only when late or cancelled", async () => {
    const normal = await mountKot([order({ creation: ago(4) })]);
    expect(title(normal)).not.toContain("bg-[var(--rd)]");
    expect(find(normal, "kot-item-status").exists()).toBe(false);

    api.get.mockResolvedValue(reply([order({ creation: ago(22) })], { kot_alert_time: 15 }));
    await normal.vm.fetchKOT();
    expect(title(normal)).toContain("bg-[var(--rd)]");
    expect(find(normal, "ticket-age").text()).toBe("Late, 22 min");

    const changed = await mountKot([ticket("Order Modified", [item("R1", { cancelled_qty: 0 })])]);
    expect(title(changed)).not.toContain("bg-[var(--rd)]");
    expect(find(changed, "ticket-type").text()).toBe("Order changed");
  });

  it("makes Serve solid only when every dish is ready", async () => {
    const waiting = await mountKot([order()]);
    expect(find(waiting, "serve").classes()).not.toContain("bg-[var(--t1)]");

    const ready = await mountKot([ticket("New Order", [item("R1", { cancelled_qty: 0, state: "READY" })])]);
    expect(find(ready, "serve").classes()).toContain("bg-[var(--t1)]");
  });

  it("says how many of a dish were cancelled", async () => {
    const wrapper = await mountKot([ticket("Partially cancelled", [item("R1")])]);

    expect(find(wrapper, "cancelled-count").text()).toBe("Cancelled: 1 of 3");
  });

  it("continues a long ticket under the same title, with one Serve at the end", async () => {
    const wrapper = await mountKot([ticket("New Order", Array.from({ length: 24 }, (_, i) => item(`R${i}`, { cancelled_qty: 0 })))]);

    const parts = wrapper.findAll('[data-testid="part"]').map((part) => part.text());
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]).toBe(`1/${parts.length}`);
    expect(wrapper.findAll('[data-testid="kot-item"]')).toHaveLength(24);
    expect(wrapper.findAll('[data-testid="serve"]')).toHaveLength(1);
  });

  it("marks a dish only when it is no longer waiting", async () => {
    const wrapper = await mountKot([ticket("New Order", [item("R1", { cancelled_qty: 0, state: "READY" })])]);

    expect(find(wrapper, "kot-item-status").text()).toBe("Ready");
  });

  it("draws a cancelled ticket differently from a late one", async () => {
    const wrapper = await mountKot([ticket("Cancelled", [item("R1")])]);

    expect(find(wrapper, "ticket").classes()).toContain("border-dashed");
    expect(title(wrapper)).not.toContain("bg-[var(--rd)]");
  });

  it("counts the orders that do not fit and names the late ones", async () => {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
      const off = this.dataset?.ticket === "B";
      return { left: off ? 2000 : 0, right: off ? 2300 : this.dataset?.ticket ? 300 : 1280, top: 0 };
    });
    api.get.mockResolvedValue(
      reply(
        [order({ name: "A", creation: ago(1) }), order({ name: "B", invoice: "INV-0009", creation: ago(30) })],
        { kot_alert_time: 15 }
      )
    );
    const { default: Kot } = await import("./kot.vue");
    mount(Kot, { props: { production: "Kitchen" } });
    await flushPromises();

    expect(kitchenStatus.hidden).toBe(1);
    expect(kitchenStatus.lateHidden).toBe("#0009");
    rect.mockRestore();
  });
});

describe("a lost connection on the kitchen screen", () => {
  beforeEach(() => {
    quiet();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date(2026, 11, 31, 12, 0));
  });
  afterEach(() => vi.useRealTimers());

  async function open() {
    const { default: Kot } = await import("./kot.vue");
    const wrapper = mount(Kot, { props: { production: "Kitchen" } });
    await flushPromises();
    return wrapper;
  }
  async function wait(ms) {
    await vi.advanceTimersByTimeAsync(ms);
    await flushPromises();
  }

  it.each([
    ["no network", () => Promise.reject({ httpStatus: 0 })],
    ["a server error", () => Promise.reject({ httpStatus: 500 })],
    ["a reply that is not a ticket list", () => Promise.resolve("<html>")],
  ])("never says there are no orders after %s, and retries", async (_, fail) => {
    api.get.mockImplementation(fail);
    const wrapper = await open();

    expect(wrapper.text()).not.toContain("No orders");
    expect(find(wrapper, "connection-lost").text()).toContain("Connection lost since");
    expect(find(wrapper, "connection-lost").text()).toContain("Orders could not be loaded.");
    expect(find(wrapper, "orders-unknown").exists()).toBe(true);
    expect(kitchenStatus.orders).toBeNull();

    api.get.mockImplementation(() => Promise.resolve(reply([])));
    await wait(5000);

    expect(find(wrapper, "connection-lost").exists()).toBe(false);
    expect(find(wrapper, "no-orders").exists()).toBe(true);
  });

  it("keeps the last tickets and says how old they are", async () => {
    api.get.mockResolvedValue(reply([order()]));
    const wrapper = await open();
    api.get.mockRejectedValue({ httpStatus: 0 });
    await wait(30000);
    await wait(60000);

    const banner = find(wrapper, "connection-lost").text();
    expect(banner).toContain("Connection lost since 12:00");
    expect(banner).toContain("Orders shown are from 12:00");
    expect(wrapper.text()).toContain("Chicken Biryani");
  });

  it("treats a request that never answers as lost", async () => {
    api.get.mockReturnValue(new Promise(() => {}));
    const wrapper = await open();
    expect(wrapper.text()).toContain("Loading orders...");

    await wait(15000);

    expect(find(wrapper, "connection-lost").exists()).toBe(true);
  });

  it("shows the loss as soon as the device goes offline", async () => {
    api.get.mockResolvedValue(reply([]));
    const wrapper = await open();
    window.dispatchEvent(new Event("offline"));
    await flushPromises();

    expect(find(wrapper, "connection-lost").exists()).toBe(true);
    expect(wrapper.text()).not.toContain("No orders");
  });

  it("offers Log in only when the server says the user is signed out", async () => {
    api.user.mockRejectedValue({ httpStatus: 403 });
    const wrapper = await open();

    expect(find(wrapper, "login-modal").text()).toContain("Not permitted");
    expect(button(wrapper, "Log in")).toBeDefined();
    expect(api.get).not.toHaveBeenCalled();
    expect(wrapper.text()).not.toContain("No orders");
  });

  it("treats a network failure in the sign-in check as a lost connection, and retries", async () => {
    api.user.mockRejectedValue({ httpStatus: 0 });
    api.get.mockResolvedValue(reply([]));
    const wrapper = await open();

    expect(find(wrapper, "connection-lost").text()).toContain("Connection lost since");
    expect(wrapper.text()).not.toContain("Not permitted");
    expect(find(wrapper, "login-modal").exists()).toBe(false);

    api.user.mockResolvedValue("chef@example.com");
    await wait(5000);
    expect(find(wrapper, "no-orders").exists()).toBe(true);
  });

  it("shows the login dialog when a session ends later, keeping the tickets", async () => {
    api.get.mockResolvedValue(reply([order()]));
    const wrapper = await open();
    api.get.mockRejectedValue({ httpStatus: 403 });
    api.user.mockRejectedValue({ httpStatus: 403 });
    await wait(30000);

    expect(find(wrapper, "login-modal").exists()).toBe(true);
    expect(wrapper.text()).toContain("Chicken Biryani");
  });

  it("does not offer Log in to a signed-in user who is refused the list", async () => {
    api.get.mockRejectedValue({ httpStatus: 403 });
    const wrapper = await open();

    expect(find(wrapper, "login-modal").exists()).toBe(false);
    expect(find(wrapper, "connection-lost").text()).toContain("Not permitted");
  });

  it("keeps refreshing by itself, and faster when live updates are off", async () => {
    api.get.mockResolvedValue(reply([]));
    api.listeners = {};
    const wrapper = await open();
    await wait(30000);
    expect(api.get).toHaveBeenCalledTimes(2);

    api.listeners.disconnect();
    await flushPromises();
    expect(find(wrapper, "live-off").exists()).toBe(true);
    await wait(10000);
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it("asks again when the header refresh button is used", async () => {
    api.get.mockResolvedValue(reply([]));
    await open();
    window.dispatchEvent(new CustomEvent("mosaic:refresh"));
    await flushPromises();

    expect(api.get).toHaveBeenCalledTimes(2);
  });
});

describe("live updates on the kitchen screen", () => {
  it("asks for the open unit and listens on the branch returned for it", async () => {
    api.listeners = {};
    const wrapper = await mountKot([]);

    expect(api.get).toHaveBeenCalledWith("ury.ury.api.ury_kot_display.kot_list", {
      production: "Kitchen",
    });
    expect(Object.keys(api.listeners)).toEqual(
      expect.arrayContaining(["kot_update_URY_Kitchen", "kot_error_URY_Kitchen"])
    );
    wrapper.unmount();
  });
});

describe("ticket age", () => {
  it("counts from the day the ticket was created", async () => {
    const wrapper = await mountKot([]);
    const created = new Date(Date.now() - 50 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    const creation = `${created.getFullYear()}-${pad(created.getMonth() + 1)}-${pad(created.getDate())} ${pad(created.getHours())}:${pad(created.getMinutes())}:${pad(created.getSeconds())}.123456`;

    expect(wrapper.vm.calculateTimeRemaining(creation).label).toBe("50 h 00");
    wrapper.unmount();
  });
});

describe("changed notes on the kitchen screen", () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({ json: async () => ({ message: { site_name: "test" } }) });
    vi.spyOn(console, "log").mockImplementation(() => {});
    api.get.mockReset();
  });

  const order = (row, extra = {}) => ({
    ...ticket("New Order", [item("R1", { cancelled_qty: 0, ...row })]),
    ...extra,
  });

  it("marks the dish whose note changed, or was removed", async () => {
    const changed = await mountKot([order({ comments: "NO NUTS", note_changed: 1 })]);
    expect(changed.find('[data-testid="note-changed"]').text()).toBe("Note changed");
    expect(changed.text()).toContain("NO NUTS");

    const removed = await mountKot([order({ comments: "", note_changed: 1 })]);
    expect(removed.find('[data-testid="note-changed"]').text()).toBe("Note removed");
  });

  it("marks a changed order note, and nothing on an untouched ticket", async () => {
    const changed = await mountKot([order({}, { comments: "rush", order_note_changed: 1 })]);
    expect(changed.find('[data-testid="order-note-changed"]').text()).toBe("Order note changed");

    const untouched = await mountKot([order({ comments: "mild" })]);
    expect(untouched.find('[data-testid="note-changed"]').exists()).toBe(false);
    expect(untouched.find('[data-testid="order-note-changed"]').exists()).toBe(false);
  });
});

describe("a ticket that could not be made", () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({ json: async () => ({ message: { site_name: "test" } }) });
    vi.spyOn(console, "log").mockImplementation(() => {});
    api.get.mockReset();
    api.listeners = {};
  });

  const failed = (invoice, table) => ({ failed: 1, invoice, production: "Kitchen", restaurant_table: table });
  const notices = (wrapper) => wrapper.findAll('[data-testid="no-ticket"] p').map((p) => p.text());
  const send = async (payload) => {
    api.listeners.kot_error_URY_Kitchen(payload);
    await flushPromises();
  };

  it("names the table, or the bill of a takeaway, and is not called late", async () => {
    const wrapper = await mountKot([]);

    await send(failed("INV-1", "SC-T2"));
    await send(failed("INV-2", null));

    expect(notices(wrapper)).toEqual([
      "No kitchen ticket could be made for table SC-T2. Ask the till for the order.",
      "No kitchen ticket could be made for bill INV-2. Ask the till for the order.",
    ]);
    expect(wrapper.text()).not.toContain("Late order");
  });

  it("is told once for a bill, stays until closed, and is not told again", async () => {
    const wrapper = await mountKot([]);
    vi.useFakeTimers();

    await send(failed("INV-1", "SC-T2"));
    await send(failed("INV-1", "SC-T2"));
    vi.advanceTimersByTime(60000);
    await flushPromises();
    expect(notices(wrapper)).toHaveLength(1);

    await wrapper.find('[data-testid="no-ticket"] button').trigger("click");
    await send(failed("INV-1", "SC-T2"));
    expect(notices(wrapper)).toEqual([]);
    vi.useRealTimers();
  });
});
