import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import OrderPanel from "./OrderPanel";
import { showToast } from "@ury/ui";
import { syncOrder } from "../lib/order-api";

/** A refusal this user may override, as sync_order sends it. */
const REFUSED = {
  httpStatus: 417,
  exception: "ValidationError",
  error_payload: { code: "SM_MODE_DISABLED", can_override: true },
};

const h = vi.hoisted(() => ({
  state: {} as { activeOrders: any[]; orderId: string | null; profileFlag: number },
  getOrderKotStatus: vi.fn(),
}));

vi.mock("../lib/kot-status-api", () => ({
  getOrderKotStatus: h.getOrderKotStatus,
}));

vi.mock("../store/pos-store", () => ({
  usePOSStore: Object.assign(() => ({
    activeOrders: h.state.activeOrders,
    removeFromOrder: vi.fn(),
    updateQuantity: vi.fn(),
    clearOrder: vi.fn(),
    setSelectedItem: vi.fn(),
    orderLoading: false,
    isOrderInteractionDisabled: () => false,
    isUpdatingOrder: false,
    posProfile: { name: "prof1", cashier: "c1", owner: "o1", custom_disable_cart_kot_status: h.state.profileFlag },
    selectedOrderType: "Dine In",
    selectedTable: "Table-1",
    selectedRoom: "Main",
    selectedCustomer: { name: "cust1" },
    selectedAggregator: null,
    resetOrderState: vi.fn(),
    paymentModes: ["Cash"],
    orderId: h.state.orderId,
    orderComment: "",
    setOrderComment: vi.fn(),
    noOfPax: 2,
    setNoOfPax: vi.fn(),
    lastModifiedTime: null,
  }), { getState: () => ({ pendingSend: null, setPendingSend: () => {} }) }),
}));

vi.mock("../store/root-store", () => ({
  useRootStore: (selector: any) => selector({ user: { name: "user1" } }),
}));

vi.mock("../lib/order-api", () => ({
  syncOrder: vi.fn(),
}));

vi.mock("@ury/ui", () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Badge: ({ children, ...props }: any) => <span {...props}>{children}</span>,
  cn: (...c: any[]) => c.filter(Boolean).join(" "),
  Spinner: ({ message }: any) => <div>{message}</div>,
  showToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@ury/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ury/core")>()),
  formatCurrency: () => "amount",
}));

vi.mock("./CustomerSelect", () => ({
  CustomerSelect: () => <div>Customer Select</div>,
}));

vi.mock("./OrderTypeSelect", () => ({
  default: () => <div>Order Type Select</div>,
}));

vi.mock("./ProductDialog", () => ({
  default: () => <div>Product Dialog</div>,
}));

vi.mock("./CommentDialog", () => ({
  default: () => <div>Comment Dialog</div>,
}));

vi.mock("../i18n", () => ({
  t: (key: string) => key,
}));

beforeEach(() => {
  h.state = { activeOrders: [], orderId: null, profileFlag: 0 };
  h.getOrderKotStatus.mockReset();
});

describe("OrderPanel", () => {
  it("renders empty cart when no orders", () => {
    render(<OrderPanel />, { wrapper: MemoryRouter });
    expect(screen.getByText("cart.empty_title")).toBeInTheDocument();
  });

  it("renders order type select", () => {
    render(<OrderPanel />, { wrapper: MemoryRouter });
    expect(screen.getByText("Order Type Select")).toBeInTheDocument();
  });

  it("renders customer select", () => {
    render(<OrderPanel />, { wrapper: MemoryRouter });
    expect(screen.getByText("Customer Select")).toBeInTheDocument();
  });

  it("displays pax counter", () => {
    render(<OrderPanel />, { wrapper: MemoryRouter });
    expect(screen.getByText("cart.pax")).toBeInTheDocument();
  });

  it("resends a refused order once, with a request id, on a double press of the override", async () => {
    h.state.activeOrders = [{ uniqueId: "u1", id: "ITEM-1", item: "ITEM-1", name: "Americano", price: 12, quantity: 1 }];
    let answer: (value: unknown) => void = () => undefined;
    vi.mocked(syncOrder)
      .mockReset()
      .mockRejectedValueOnce(REFUSED)
      .mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }) as never);
    render(<OrderPanel />, { wrapper: MemoryRouter });
    fireEvent.click(screen.getByText("cart.send_to_kitchen"));
    const reason = await screen.findByLabelText("service_mode_refusal.reason_label");
    await act(async () => undefined); // the dialog clears the reason in an effect when it opens
    fireEvent.change(reason, { target: { value: "VIP" } });

    const send = screen.getByText("service_mode_refusal.override_send");
    act(() => {
      send.click();
      send.click();
    });
    expect(syncOrder).toHaveBeenCalledTimes(2); // the refused send and one resend
    const [[first], [resend]] = vi.mocked(syncOrder).mock.calls;
    expect(resend.mode_override_reason).toBe("VIP");
    expect(resend.request_id).toEqual(expect.any(String));
    expect(resend.request_id).not.toBe(first.request_id);

    await act(async () => answer({ message: {} }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each([
    [{ httpStatus: 417, _server_messages: JSON.stringify([JSON.stringify({ message: "Table is taken" })]) }, "Table is taken"],
  ])("says in the panel why the order was not saved, until the next send", async (refusal, text) => {
    h.state.activeOrders = [{ uniqueId: "u1", id: "ITEM-1", item: "ITEM-1", name: "Americano", price: 12, quantity: 1 }];
    vi.mocked(syncOrder).mockReset().mockRejectedValueOnce(refusal).mockReturnValueOnce(new Promise(() => undefined) as never);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<OrderPanel />, { wrapper: MemoryRouter });
    fireEvent.click(screen.getByText("cart.send_to_kitchen"));

    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(showToast.error).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("cart.send_to_kitchen"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  describe("KOT status badge", () => {
    const cartItem = {
      uniqueId: "u1", item: "ITEM-1", name: "Americano", price: 12, quantity: 1,
    };
    const open = (profileFlag: number) => {
      h.state = { activeOrders: [cartItem], orderId: "INV-1", profileFlag };
      h.getOrderKotStatus.mockResolvedValue({ items: { "ITEM-1": "QUEUED" }, kots: [] });
    };

    it("shows the badge by default", async () => {
      open(0);
      render(<OrderPanel />, { wrapper: MemoryRouter });
      expect(await screen.findByTestId("kot-status-badge")).toHaveTextContent("order.kot_sent");
      expect(h.getOrderKotStatus).toHaveBeenCalledWith("INV-1");
    });

    it("shows each line's note, and no badge on a line not yet sent", async () => {
      open(0);
      h.state.activeOrders = [cartItem, { ...cartItem, uniqueId: "u2", comment: "no nuts", unsent: true }];
      render(<OrderPanel />, { wrapper: MemoryRouter });
      expect(await screen.findAllByTestId("kot-status-badge")).toHaveLength(1);
      expect(screen.getByText("no nuts")).toBeInTheDocument();
    });

    it("hides the badge and skips the status call when the profile hides it", async () => {
      open(1);
      render(<OrderPanel />, { wrapper: MemoryRouter });
      await Promise.resolve();
      expect(screen.queryByTestId("kot-status-badge")).not.toBeInTheDocument();
      expect(h.getOrderKotStatus).not.toHaveBeenCalled();
    });
  });
});
