import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import CaptainOrder from "./CaptainOrder";
import { syncOrder } from "../../lib/order-api";

/** A refusal this user may override, as sync_order sends it. */
const REFUSED = {
  httpStatus: 417,
  exception: "ValidationError",
  error_payload: { code: "SM_MODE_DISABLED", can_override: true },
};

const h = vi.hoisted(() => ({ tableContext: {} as object, store: {} as object }));

vi.mock("../hooks/useTableOrderContext", () => ({
  useTableOrderContext: () => ({
    context: null,
    permissions: null,
    isContextLoading: true,
    contextError: null,
    isOrderReady: false,
    alreadyOrderedLines: [],
    newOrChangedLines: [],
    reductionPendingLines: [],
    ...h.tableContext,
  }),
}));

vi.mock("../../store/pos-store", () => ({
  usePOSStore: Object.assign(() => ({
    activeOrders: [],
    removeFromOrder: vi.fn(),
    updateQuantity: vi.fn(),
    updateItemComment: vi.fn(),
    setSelectedItem: vi.fn(),
    isUpdatingOrder: false,
    orderId: null,
    posProfile: null,
    paymentModes: [],
    orderComment: "",
    noOfPax: 1,
    setNoOfPax: vi.fn(),
    lastModifiedTime: null,
    selectedRoom: "",
    selectedCustomer: null,
    clearTableOrder: vi.fn(),
    isOrderInteractionDisabled: () => false,
    setSelectedOrderType: vi.fn(),
    ...h.store,
  }), { getState: () => ({ pendingSend: null, setPendingSend: () => {} }) }),
}));

vi.mock("../../store/root-store", () => ({
  useRootStore: (selector: any) => selector({ user: { name: "user1" } }),
}));

vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ table: "T1" }),
}));

vi.mock("../../lib/order-api", () => ({
  syncOrder: vi.fn(),
  reprintKot: vi.fn(),
  tableTransfer: vi.fn(),
  captainTransfer: vi.fn(),
}));

vi.mock("../../lib/print", () => ({ printOrder: vi.fn() }));
vi.mock("../../lib/invoice-api", () => ({ resolvePrintFormat: vi.fn(() => "default") }));
vi.mock("../../lib/table-api", () => ({ getVacantTablesForBranch: vi.fn() }));

vi.mock("@ury/ui", () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Spinner: ({ message }: any) => <div>{message}</div>,
  cn: (...args: any[]) => args.filter(Boolean).join(" "),
  showToast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@ury/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ury/core")>()),
  formatCurrency: (amount: number) => `Rs. ${amount}`,
}));

vi.mock("../components/CaptainMenu", () => ({ default: () => <div>Menu</div> }));
vi.mock("../components/CaptainOrderLine", () => ({ default: () => <div>Line</div> }));
vi.mock("../components/CaptainActionsMenu", () => ({ default: () => <div>Actions</div> }));
vi.mock("../../components/ProductDialog", () => ({ default: () => null }));
vi.mock("../../components/CommentDialog", () => ({ default: () => null }));
vi.mock("../../components/TableTransferDialog", () => ({ default: () => null }));
vi.mock("../../components/CaptainTransferDialog", () => ({ default: () => null }));
vi.mock("../../components/CustomerSelect", () => ({ CustomerSelect: () => null }));

describe("CaptainOrder", () => {
  beforeEach(() => {
    h.tableContext = {};
    h.store = {};
  });

  it("resends a refused order once, with a request id, on a double press of the override", async () => {
    const line = { uniqueId: "u1", id: "ITEM-1", item: "ITEM-1", name: "Americano", price: 12, quantity: 1 };
    h.tableContext = {
      context: { table: { name: "T1", is_take_away: 0 }, order: null },
      permissions: { view: true, modify: true },
      isContextLoading: false,
      isOrderReady: true,
      newOrChangedLines: [{ ...line, uniqueId: "u1" }],
    };
    h.store = {
      activeOrders: [line],
      posProfile: { name: "prof1", cashier: "c1", owner: "o1" },
      paymentModes: ["Cash"],
      selectedCustomer: { id: "cust1", name: "cust1" },
      selectedOrderType: "Dine In",
    };
    vi.mocked(syncOrder)
      .mockReset()
      .mockRejectedValueOnce(REFUSED)
      .mockReturnValueOnce(new Promise(() => undefined) as never);
    render(<CaptainOrder />);
    fireEvent.click(screen.getAllByRole("button", { name: /send/i })[0]);
    const reason = await screen.findByRole("textbox", { name: /override reason/i });
    await act(async () => undefined); // the dialog clears the reason in an effect when it opens
    fireEvent.change(reason, { target: { value: "VIP" } });

    const send = screen.getByRole("button", { name: /send with override/i });
    act(() => {
      send.click();
      send.click();
    });
    expect(syncOrder).toHaveBeenCalledTimes(2); // the refused send and one resend
    const [[first], [resend]] = vi.mocked(syncOrder).mock.calls;
    expect(resend.mode_override_reason).toBe("VIP");
    expect(resend.request_id).toEqual(expect.any(String));
    expect(resend.request_id).not.toBe(first.request_id);
  });

  it("renders loading state", () => {
    render(<CaptainOrder />);
    expect(screen.getByText(/Loading table/)).toBeInTheDocument();
  });
});
