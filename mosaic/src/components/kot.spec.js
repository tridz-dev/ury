import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), listeners: {} }));

vi.mock("frappe-js-sdk", () => ({
  FrappeApp: class {
    auth() {
      return { getLoggedInUser: () => Promise.resolve("manager@example.com") };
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
    expect(button(wrapper, "Serve")).toBeUndefined();
  });

  it("shows a note instead of the buttons to a non-manager", async () => {
    const wrapper = await mountKot([ticket("Partially cancelled", [item("R1")])], false);

    expect(wrapper.find('[data-testid="manager-note"]').text()).toBe("A manager must clear this");
    expect(button(wrapper, "Return to Stock")).toBeUndefined();
    expect(button(wrapper, "Mark as Wasted")).toBeUndefined();
  });

  it("asks before saving, and No saves nothing", async () => {
    const wrapper = await mountKot([ticket("Partially cancelled", [item("R1")])]);
    await button(wrapper, "Return to Stock").trigger("click");

    expect(wrapper.find('[data-testid="disposition-question"]').text()).toBe(
      "Return 1 x Chicken Biryani to stock?"
    );
    await wrapper.find('[data-testid="disposition-no"]').trigger("click");

    expect(api.post).not.toHaveBeenCalled();
    expect(button(wrapper, "Return to Stock")).toBeDefined();
  });

  it("removes the ticket once the server closes it", async () => {
    api.post.mockResolvedValue({ message: { kot_closed: true } });
    const wrapper = await mountKot([ticket("Cancelled", [item("R1")])]);
    await button(wrapper, "Mark as Wasted").trigger("click");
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
    await button(wrapper, "Return to Stock").trigger("click");
    await wrapper.find('[data-testid="disposition-yes"]').trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Naan");
    expect(button(wrapper, "Return to Stock")).toBeDefined();
  });

  it("keeps the ticket and its buttons when saving fails", async () => {
    api.post.mockRejectedValue({
      message: "There was an error.",
      _server_messages: JSON.stringify([JSON.stringify({ message: "<b>Salad</b> is not allowed" })]),
    });
    const wrapper = await mountKot([ticket("Partially cancelled", [item("R1")])]);
    await button(wrapper, "Mark as Wasted").trigger("click");
    await wrapper.find('[data-testid="disposition-yes"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-testid="action-error"]').text()).toContain("Salad is not allowed");
    expect(button(wrapper, "Mark as Wasted")).toBeDefined();
  });
});

const SERVE = "ury.ury.api.ury_kot_display.serve_kot";
const find = (wrapper, id) => wrapper.find(`[data-testid="${id}"]`);
const order = (extra = {}) => ({ ...ticket("New Order", [item("R1", { cancelled_qty: 0 })]), ...extra });
const reply = (KOT, extra = {}) => ({ message: { KOT, Branch: "URY", audio_alert: 0, ...extra } });

async function serve(wrapper) {
  await find(wrapper, "serve").trigger("click");
  await find(wrapper, "serve-yes").trigger("click");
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
    expect(wrapper.text()).toContain("Serve this order?");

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

    expect(wrapper.text()).not.toContain("No active orders");
    expect(find(wrapper, "connection-lost").text()).toContain("Connection lost since");
    expect(find(wrapper, "connection-lost").text()).toContain("Orders could not be loaded.");
    expect(find(wrapper, "orders-unknown").exists()).toBe(true);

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
    expect(wrapper.text()).not.toContain("No active orders");
  });

  it("offers Login when the session has ended", async () => {
    api.get.mockRejectedValue({ httpStatus: 403 });
    const wrapper = await open();

    expect(button(wrapper, "Login")).toBeDefined();
    expect(wrapper.text()).not.toContain("No active orders");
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

    expect(wrapper.vm.calculateTimeRemaining(creation).label).toBe("50:00");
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
