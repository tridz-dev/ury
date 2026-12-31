import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { showToast } from "@ury/ui";
import Orders from "./Orders";
import { cancelOrder, reduceOrderItemQty, reprintKot, splitBill } from "../lib/order-api";
import { getPaidOnline, searchPosInvoice } from "../lib/invoice-api";
import { MemoryRouter } from "react-router-dom";
import { printOrder } from "../lib/print";

// Mock UI components first
vi.mock("@ury/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ury/ui")>()),
  Spinner: () => <div data-testid="spinner">Loading...</div>,
  Button: ({ children, onClick, ...props }: any) => (
    <button onClick={onClick} {...props}>
      {children}
    </button>
  ),
  Badge: ({ children }: any) => (
    <span data-testid="badge">{children}</span>
  ),
  Card: ({ children }: any) => <div data-testid="card">{children}</div>,
  CardContent: ({ children }: any) => <div>{children}</div>,
  Dialog: ({ children, open }: any) => open ? <div data-testid="dialog">{children}</div> : null,
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  DialogDescription: ({ children }: any) => <p>{children}</p>,
  DialogFooter: ({ children }: any) => <div>{children}</div>,
  showToast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
  cn: (...args: unknown[]) => args.filter(Boolean).join(" "),
  selectedClass: "selected",
  EmptyState: ({ title, action }: any) => (
    <div>
      {title}
      {action && <button onClick={action.onClick}>{action.label}</button>}
    </div>
  ),
  Textarea: ({ value, onChange, ...props }: any) => (
    <textarea value={value} onChange={onChange} {...props} />
  ),
}));

// Create a mock store object with correct pagination structure
const mockRootStoreState = {
  orders: [],
  orderLoading: false,
  ordersError: null,
  selectedStatus: "Unbilled",
  pagination: { currentPage: 1, hasNextPage: false },
  selectedOrder: null,
  selectedOrderItems: [],
  selectedOrderTaxes: [],
  selectedOrderLoading: false,
  selectedOrderError: null,
  fetchOrders: vi.fn(),
  setSelectedStatus: vi.fn(),
  goToNextPage: vi.fn(),
  goToPreviousPage: vi.fn(),
  selectOrder: vi.fn(),
  clearSelectedOrder: vi.fn(),
  orderSearchQuery: "",
  user: { name: "cashier@example.com", roles: ["URY Cashier"] },
};

vi.mock("../store/root-store", () => ({
  useRootStore: Object.assign(vi.fn(() => mockRootStoreState), {
    getState: () => mockRootStoreState,
    setState: vi.fn(),
  }),
}));

const mockPosStore: {
  posProfile: {
    name: string;
    enable_payment_without_printing?: number;
    enable_kot_reprint?: number;
    role_allowed_for_billing?: { role: string }[];
    default_customer?: { customer: string };
  } | null;
  resetOrderState: ReturnType<typeof vi.fn>;
  setSelectedOrderType: ReturnType<typeof vi.fn>;
  setOrderForUpdate: ReturnType<typeof vi.fn>;
  setSelectedTable: ReturnType<typeof vi.fn>;
  setSelectedCustomer: ReturnType<typeof vi.fn>;
  setSelectedAggregator: ReturnType<typeof vi.fn>;
  fetchAggregatorMenu: ReturnType<typeof vi.fn>;
  setNoOfPax: ReturnType<typeof vi.fn>;
  setOrderComment: ReturnType<typeof vi.fn>;
  loadOrderItems: ReturnType<typeof vi.fn>;
  restoreOrderForEdit: ReturnType<typeof vi.fn>;
} = {
  posProfile: { name: "POS-001" },
  resetOrderState: vi.fn(),
  setSelectedOrderType: vi.fn(),
  setOrderForUpdate: vi.fn(),
  setSelectedTable: vi.fn(),
  setSelectedCustomer: vi.fn(),
  setSelectedAggregator: vi.fn(),
  fetchAggregatorMenu: vi.fn(),
  setNoOfPax: vi.fn(),
  setOrderComment: vi.fn(),
  loadOrderItems: vi.fn(),
  restoreOrderForEdit: vi.fn(),
};

vi.mock("../store/pos-store", () => ({
  usePOSStore: () => mockPosStore,
}));

// Mock react-router
const navigateMock = vi.fn();
vi.mock("react-router-dom", async (importActual) => ({
  ...(await importActual<typeof import("react-router-dom")>()),
  useNavigate: () => navigateMock,
}));

// Mock core functions
vi.mock("@ury/core", () => ({
  formatCurrency: (amount: number) => `Rs. ${amount}`,
  normalizeFrappeTime: (time: any) => time || "2026-11-03 12:00:00",
  derivePOSCapabilities: (user: any) => ({
    canSettlePayment: Boolean(user?.roles?.includes("URY Cashier")),
  }),
  parseFrappeError: (err: any, fallback?: string) => err?.message || fallback,
  isServerAnswer: (err: any) => err?.httpStatus >= 400 && err?.httpStatus <= 500,
  call: {
    get: vi.fn().mockResolvedValue({ message: true }),
  },
}));

// Mock order API
vi.mock("../lib/order-api", () => ({
  splitBill: vi.fn().mockResolvedValue(undefined),
  cancelOrder: vi.fn().mockResolvedValue(undefined),
  reprintKot: vi.fn().mockResolvedValue(undefined),
  reduceOrderItemQty: vi.fn().mockResolvedValue({ cancel_kot_names: ["KOT-9"] }),
  isOrderTypeNotAllowedError: vi.fn(() => false),
  isLastItemCannotBeRemovedError: vi.fn(() => false),
}));

// Mock invoice API
vi.mock("../lib/invoice-api", () => ({
  getPaidOnline: vi.fn().mockResolvedValue(0),
  searchPosInvoice: vi.fn().mockResolvedValue({ data: [] }),
  getOrdersTabForInvoice: vi.fn(),
  getSplitGroup: vi.fn(),
  payableTotal: (o: any) => Number(o.rounded_total) || Number(o.grand_total) || 0,
  getCombinedOrderTotals: vi.fn(() => ({
    grandTotal: 1000,
    roundedTotal: 1000,
  })),
  isMergedBill: vi.fn(() => false),
  resolvePrintFormat: vi.fn(() => "Thermal"),
  mapSplitGroupInvoiceToPOSInvoice: vi.fn(),
}));

// Mock print
vi.mock("../lib/print", () => ({
  printOrder: vi.fn().mockResolvedValue(undefined),
}));

// Mock table utils
vi.mock("../lib/table-utils", () => ({
  formatMergedTableLabel: vi.fn((table) => table),
}));

// Mock i18n with proper number formatting support
vi.mock("../i18n", () => ({
  getActiveLanguage: () => "en",
  t: (key: string, opts?: any) => {
    if (key === 'orders.pagination.page' && opts?.number) {
      return `Page ${opts.number}`;
    }
    return key;
  },
}));

// Mock components
vi.mock("../components/OrderStatusSidebar", () => ({
  default: () => <div data-testid="order-status-sidebar" />,
}));

const splitDone = vi.hoisted(() => vi.fn());
vi.mock("../components/BillSplitDialog", () => ({
  default: ({ onConfirm }: { onConfirm: (payload: object) => Promise<void> }) => (
    <button data-testid="split-dialog" onClick={() => void onConfirm({ itemsToMove: [{ name: "r1", qty: 1 }] }).then(() => splitDone("closed"), (error: Error) => splitDone(error.message))} />
  ),
}));

vi.mock("../components/BillMergeDialog", () => ({
  default: () => <div data-testid="merge-dialog" />,
}));

vi.mock("../components/OrderServiceActions", () => ({
  default: () => null,
}));

vi.mock("../components/SplitGroupPanel", () => ({
  default: () => <div data-testid="split-group-panel" />,
}));

vi.mock("../components/MergedBillPanel", () => ({
  default: () => <div data-testid="merged-bill-panel" />,
}));

const renderPage = (path = "/orders") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Orders />
    </MemoryRouter>
  );

describe("Orders Page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRootStoreState.fetchOrders.mockClear();
  });

  it("renders the orders page", () => {
    renderPage();

    expect(screen.getByTestId("order-status-sidebar")).toBeInTheDocument();
  });

  it("fetches orders on mount", async () => {
    renderPage();

    await waitFor(() => {
      expect(mockRootStoreState.fetchOrders).toHaveBeenCalled();
    });
  });

  it("shows loading spinner when orders are loading", () => {
    mockRootStoreState.orderLoading = true;

    renderPage();

    expect(screen.getByTestId("spinner")).toBeInTheDocument();

    mockRootStoreState.orderLoading = false;
  });

  it("renders with empty orders list initially", async () => {
    mockRootStoreState.orders = [];

    renderPage();

    await waitFor(() => {
      expect(mockRootStoreState.fetchOrders).toHaveBeenCalled();
    });
  });

  it("has OrderStatusSidebar component", () => {
    renderPage();

    expect(screen.getByTestId("order-status-sidebar")).toBeInTheDocument();
  });

  it("displays no order message when no order is selected", () => {
    mockRootStoreState.selectedOrder = null;
    renderPage();

    expect(screen.getByText("orders.choose_order")).toBeInTheDocument();
  });

  it("shows the pager only when there is more than one page", () => {
    mockRootStoreState.orders = [];
    const view = renderPage();
    expect(screen.queryByText("orders.pagination.previous")).not.toBeInTheDocument();
    view.unmount();

    mockRootStoreState.pagination = { currentPage: 1, hasNextPage: true };
    renderPage();
    expect(screen.getByText("orders.pagination.next")).toBeInTheDocument();
    mockRootStoreState.pagination = { currentPage: 1, hasNextPage: false };
  });

  it("says the list did not load without the server's wording, and tries again", () => {
    mockRootStoreState.ordersError = "Failed to fetch POS invoices" as never;
    renderPage();
    expect(screen.getByText("orders.load_failed")).toBeInTheDocument();
    expect(screen.queryByText(/POS invoices/)).not.toBeInTheDocument();
    mockRootStoreState.ordersError = null;
  });

  const bill = {
    name: "ACC-PSINV-0001",
    status: "Draft",
    customer: "Aisha",
    order_type: "Take Away",
    invoice_printed: 0,
    posting_date: "2026-12-31",
    posting_time: "12:00:00",
    rounded_total: 184,
    paid_online: 0,
  };
  const show = (order: object, selected = true) => {
    mockRootStoreState.orders = [order] as never;
    mockRootStoreState.selectedOrder = (selected ? order : null) as never;
    return renderPage();
  };
  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "order.order_actions" }));

  describe("Pay", () => {
    beforeEach(() => {
      mockPosStore.posProfile = { name: "POS-001", role_allowed_for_billing: [{ role: "URY Cashier" }] };
      mockRootStoreState.user = { name: "cashier@example.com", roles: ["URY Cashier"] };
    });

    it("opens the payment page from a card and from the detail, printed or not", () => {
      show(bill);
      const buttons = screen.getAllByRole("button", { name: "orders.pay" });
      expect(buttons).toHaveLength(2);
      buttons.forEach((button) => fireEvent.click(button));

      expect(navigateMock.mock.calls).toEqual([
        ["/orders/ACC-PSINV-0001/pay", { state: { from: "/orders" } }],
        ["/orders/ACC-PSINV-0001/pay", { state: { from: "/orders" } }],
      ]);
      expect(showToast.error).not.toHaveBeenCalled();
    });

    it("is not offered without a billing role", () => {
      mockRootStoreState.user = { name: "captain@example.com", roles: ["URY Captain"] };
      show(bill);
      expect(screen.queryByRole("button", { name: "orders.pay" })).not.toBeInTheDocument();
    });

    it("is offered to anyone when the profile names no billing role, as the server allows", () => {
      mockPosStore.posProfile = { name: "POS-001", role_allowed_for_billing: [] };
      mockRootStoreState.user = { name: "captain@example.com", roles: ["URY Captain"] };
      show(bill);
      expect(screen.getAllByRole("button", { name: "orders.pay" })).toHaveLength(2);
    });

    it("is offered to a System Manager who holds no billing role", () => {
      mockRootStoreState.user = { name: "admin@example.com", roles: ["System Manager"] };
      show(bill);
      expect(screen.getAllByRole("button", { name: "orders.pay" })).toHaveLength(2);
    });

    it("never says Pay on a bill fully paid online", () => {
      show({ ...bill, paid_online: 184 });
      expect(screen.queryByRole("button", { name: /orders\.pay|payment\.pay_button/ })).not.toBeInTheDocument();
      // The card starts with the first step; the detail has Print beside its Close bill.
      expect(screen.getByRole("button", { name: "payment.print_bill" })).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "paid_online.close_bill" })).toHaveLength(1);
      expect(screen.getAllByText("paid_online.badge").length).toBeGreaterThan(0);
      expect(screen.getByTestId("paid-online-notice")).toHaveTextContent("paid_online.nothing_to_collect");
    });

    it("asks only for what is left on a bill paid in part", () => {
      show({ ...bill, paid_online: 164 });
      expect(screen.getAllByRole("button", { name: "payment.pay_button" })).toHaveLength(2);
      expect(screen.getByText("Rs. 20")).toBeInTheDocument();
    });

    it("offers nothing to press when a refund is due", () => {
      show({ ...bill, paid_online: 200 });
      expect(screen.queryByRole("button", { name: /orders\.pay|payment\.pay_button|paid_online\.close_bill/ })).not.toBeInTheDocument();
      expect(screen.getAllByText("paid_online.refund_first").length).toBeGreaterThan(0);
    });

    const cancel = async () => {
      openMenu();
      fireEvent.click(await screen.findByRole("button", { name: "orders.cancel_order" }));
      fireEvent.change(screen.getByPlaceholderText("order.enter_cancel_reason"), { target: { value: "left" } });
      const confirm = screen.getAllByRole("button", { name: "orders.cancel_order" });
      fireEvent.click(confirm[confirm.length - 1]);
    };

    it("cancels a bill paid online and says that a manager has to refund it", async () => {
      vi.mocked(cancelOrder).mockResolvedValueOnce(184);
      show({ ...bill, paid_online: 184 });
      await cancel();

      expect(await screen.findByText("paid_online.refund_task")).toBeInTheDocument();
      expect(showToast.success).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "common.ok" }));
      await waitFor(() => expect(screen.queryByText("paid_online.refund_task")).not.toBeInTheDocument());
    });

    it("says why the server refused to cancel", async () => {
      vi.mocked(cancelOrder).mockRejectedValueOnce(new Error("no refund task can be created"));
      show({ ...bill, paid_online: 184 });
      await cancel();

      await waitFor(() => expect(showToast.error).toHaveBeenCalledWith("no refund task can be created"));
      expect(screen.queryByText("paid_online.refund_task")).not.toBeInTheDocument();
    });
  });

  it("marks a bill with money still due apart from a fully paid one", () => {
    mockPosStore.posProfile = { name: "POS-001" };
    show({ ...bill, paid_online: 164 });
    expect(screen.getAllByText("paid_online.part_badge")).toHaveLength(2);
    // Only the footer's amount row uses the plain wording; no badge claims the bill is paid.
    expect(screen.getAllByTestId("badge").map((b) => b.textContent)).not.toContain("paid_online.badge");
  });

  it("offers no second try when a split got no answer: it says to check the bills", async () => {
    mockPosStore.posProfile = { name: "POS-001" };
    vi.mocked(splitBill).mockRejectedValueOnce({ httpStatus: 0, message: "Network Error" });
    show(bill);
    mockRootStoreState.fetchOrders.mockClear();
    fireEvent.click(screen.getByTestId("split-dialog"));

    await waitFor(() => expect(showToast.warning).toHaveBeenCalledWith("bill_split.split_unclear", { autoClose: false }));
    expect(mockRootStoreState.fetchOrders).toHaveBeenCalled();
    expect(showToast.success).not.toHaveBeenCalled();
    expect(splitBill).toHaveBeenCalledTimes(1);
  });

  it.each([[500], [504]])("offers no second try when a split ends in a %s", async (httpStatus) => {
    mockPosStore.posProfile = { name: "POS-001" };
    vi.mocked(splitBill).mockRejectedValueOnce({ httpStatus, exception: "Error" });
    show(bill);
    fireEvent.click(screen.getByTestId("split-dialog"));
    await waitFor(() => expect(showToast.warning).toHaveBeenCalledWith("bill_split.split_unclear", { autoClose: false }));
  });

  it("treats a split without an answer in 45 seconds as unclear, and lets go of the dialog", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockPosStore.posProfile = { name: "POS-001" };
      vi.mocked(splitBill).mockReturnValueOnce(new Promise(() => undefined));
      show(bill);
      splitDone.mockClear();
      // Reading the bills again may hang as well.
      mockRootStoreState.fetchOrders.mockReturnValue(new Promise(() => undefined));
      fireEvent.click(screen.getByTestId("split-dialog"));
      await act(() => vi.advanceTimersByTimeAsync(44_000));
      expect(showToast.warning).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(showToast.warning).toHaveBeenCalledWith("bill_split.split_unclear", { autoClose: false });
      expect(splitDone).toHaveBeenCalledWith("closed");
      expect(splitBill).toHaveBeenCalledTimes(1);
    } finally {
      mockRootStoreState.fetchOrders.mockReset();
      vi.useRealTimers();
    }
  });

  it("splits nothing when the check for online money does not answer, and says so", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockPosStore.posProfile = { name: "POS-001" };
      vi.mocked(getPaidOnline).mockReturnValueOnce(new Promise(() => undefined));
      show(bill);
      splitDone.mockClear();
      fireEvent.click(screen.getByTestId("split-dialog"));
      await act(() => vi.advanceTimersByTimeAsync(21_000));
      expect(splitDone).toHaveBeenCalledWith("bill_split.split_not_started");
      expect(splitBill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("Cards", () => {
    beforeEach(() => {
      mockPosStore.posProfile = { name: "POS-001", default_customer: { customer: "Walk-in" } };
    });

    it("leads a walk-in with the last five digits of the bill", () => {
      show({ ...bill, name: "ACC-PSINV-2026-00342", customer: "Walk-in" }, false);
      expect(screen.getByText("#00342 Walk-in")).toBeInTheDocument();
    });

    it("keeps a named customer's name first and the number after the type", () => {
      show({ ...bill, name: "ACC-PSINV-2026-00342" }, false);
      expect(screen.getByText("Aisha")).toBeInTheDocument();
      expect(screen.getByText("#00342")).toBeInTheDocument();
    });

    it("shows minutes within the hour, the time today and the date before that", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-31 15:00:00"));
      try {
        const at = (posting_date: string, posting_time: string, n: number) => ({
          ...bill, name: `ACC-${n}`, posting_date, posting_time,
        });
        mockRootStoreState.orders = [
          at("2026-12-31", "14:48:00", 1),
          at("2026-12-31", "09:05:00", 2),
          at("2026-12-28", "09:05:00", 3),
        ] as never;
        mockRootStoreState.selectedOrder = null;
        renderPage();
        expect(screen.getByText(/orders\.age_minutes/)).toBeInTheDocument();
        expect(screen.getByText(/9:05/)).toBeInTheDocument();
        expect(screen.getByText(/Dec 28/)).not.toHaveTextContent("9:05");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("Print first on a bill paid online", () => {
    const paid = { ...bill, paid_online: 184 };
    beforeEach(() => {
      mockPosStore.posProfile = { name: "POS-001" };
      mockRootStoreState.user = { name: "cashier@example.com", roles: ["URY Cashier"] };
    });

    it("prints from the card instead of opening payment", async () => {
      show(paid, false);
      fireEvent.click(screen.getByRole("button", { name: "payment.print_bill" }));
      await waitFor(() => expect(printOrder).toHaveBeenCalledWith(expect.objectContaining({ orderId: "ACC-PSINV-0001" })));
      expect(navigateMock).not.toHaveBeenCalled();
    });

    it("offers Close bill once printed, or when payment does not need printing", () => {
      const view = show({ ...paid, invoice_printed: 1 }, false);
      expect(screen.getByRole("button", { name: "paid_online.close_bill" })).toBeInTheDocument();
      view.unmount();

      mockPosStore.posProfile = { name: "POS-001", enable_payment_without_printing: 1 };
      show(paid, false);
      expect(screen.queryByRole("button", { name: "payment.print_bill" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "paid_online.close_bill" })).toBeInTheDocument();
    });

    it("leaves a bill with money still due on Pay", () => {
      show({ ...bill, paid_online: 164 }, false);
      expect(screen.queryByRole("button", { name: "payment.print_bill" })).not.toBeInTheDocument();
    });
  });

  describe("Sent items", () => {
    const sent = { ...bill, invoice_printed: 1 };
    const item = { name: "row-1", item_name: "Chicken Karahi", qty: 2, rate: 40, price_list_rate: 40, amount: 80 };
    beforeEach(() => {
      mockPosStore.posProfile = { name: "POS-001" };
      mockRootStoreState.selectedOrderItems = [item] as never;
    });

    const choose = () => {
      openMenu();
      fireEvent.click(screen.getByRole("button", { name: "orders.remove_sent" }));
      fireEvent.click(screen.getByRole("button", { name: "orders.reduce_qty_of" }));
    };

    it("has nothing on the bill itself that reduces a dish", () => {
      show(sent);
      expect(screen.queryByRole("button", { name: "orders.reduce_qty_of" })).not.toBeInTheDocument();
      expect(reduceOrderItemQty).not.toHaveBeenCalled();
    });

    it("asks by name, and Keep leaves the dish", () => {
      show(sent);
      choose();
      expect(screen.getByText("orders.remove_confirm_title")).toBeInTheDocument();
      expect(screen.getByText("orders.remove_confirm_body")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "orders.keep" }));
      expect(reduceOrderItemQty).not.toHaveBeenCalled();
    });

    it("sends the same request as before once confirmed", async () => {
      show(sent);
      choose();
      fireEvent.click(screen.getByRole("button", { name: "orders.remove" }));
      await waitFor(() => expect(reduceOrderItemQty).toHaveBeenCalledWith("ACC-PSINV-0001", "row-1", 1));
      expect(reduceOrderItemQty).toHaveBeenCalledTimes(1);
    });

    it("is not offered before the bill is printed", () => {
      show(bill);
      openMenu();
      expect(screen.queryByRole("button", { name: "orders.remove_sent" })).not.toBeInTheDocument();
    });
  });

  describe("Selection", () => {
    beforeEach(() => {
      mockPosStore.posProfile = { name: "POS-001" };
    });

    it("selects the bill named in the address", async () => {
      mockRootStoreState.orders = [bill] as never;
      mockRootStoreState.selectedOrder = null;
      renderPage("/orders?status=Unbilled&order=ACC-PSINV-0001");
      await waitFor(() => expect(mockRootStoreState.selectOrder).toHaveBeenCalledWith(bill));
    });

    it("finds a bill that printing moved to the other open tab, after the browser's Back", async () => {
      mockRootStoreState.orders = [];
      mockRootStoreState.selectedOrder = null;
      mockRootStoreState.selectOrder.mockClear();
      mockRootStoreState.clearSelectedOrder.mockClear();
      const printed = { ...bill, status: "Draft", invoice_printed: 1 };
      vi.mocked(searchPosInvoice).mockImplementation((async (_q: string, tab: string) => ({
        data: tab === "Draft" ? [printed] : [],
      })) as never);
      try {
        renderPage("/orders?status=Unbilled&order=ACC-PSINV-0001");
        await waitFor(() => expect(mockRootStoreState.selectOrder).toHaveBeenCalledWith(printed));
        expect(mockRootStoreState.setSelectedStatus).toHaveBeenCalledWith("Draft");
        expect(mockRootStoreState.clearSelectedOrder).not.toHaveBeenCalled();
      } finally {
        vi.mocked(searchPosInvoice).mockResolvedValue({ data: [] } as never);
      }
    });

    it("drops a selected bill that is no longer in the tab", async () => {
      mockRootStoreState.orders = [];
      mockRootStoreState.selectedOrder = bill as never;
      renderPage();
      await waitFor(() => expect(mockRootStoreState.clearSelectedOrder).toHaveBeenCalled());
    });

    it("keeps the bill open after printing an unbilled table bill", async () => {
      show(bill);
      fireEvent.click(screen.getByRole("button", { name: "order.print" }));
      await waitFor(() => expect(mockRootStoreState.setSelectedStatus).toHaveBeenCalledWith("Draft"));
      await waitFor(() => expect(mockRootStoreState.selectOrder).toHaveBeenLastCalledWith(expect.objectContaining({ name: bill.name })));
    });
  });

  it("offers Retry when the list cannot be loaded", () => {
    mockRootStoreState.ordersError = "Network down" as never;
    renderPage();
    mockRootStoreState.fetchOrders.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    mockRootStoreState.ordersError = null;
    expect(mockRootStoreState.fetchOrders).toHaveBeenCalled();
  });

  describe("KOT reprint", () => {
    const unbilledOrder = {
      name: "ACC-PSINV-0001",
      status: "Unbilled",
      invoice_printed: 0,
      rounded_total: 100,
    } as any;

    it("offers Reprint KOT when the server reports reprint printers", async () => {
      mockPosStore.posProfile = { name: "POS-001", enable_kot_reprint: 1 };
      mockRootStoreState.selectedOrder = unbilledOrder;

      renderPage();
      openMenu();
      fireEvent.click(screen.getByRole("button", { name: "cart.reprint_kot" }));

      await waitFor(() => {
        expect(reprintKot).toHaveBeenCalledWith("ACC-PSINV-0001");
        expect(showToast.success).toHaveBeenCalledWith("success.kot_reprinted");
      });
    });

    it("hides Reprint KOT when no printer is opted in", () => {
      mockPosStore.posProfile = { name: "POS-001", enable_kot_reprint: 0 };
      mockRootStoreState.selectedOrder = unbilledOrder;

      renderPage();

      openMenu();
      expect(screen.queryByRole("button", { name: "cart.reprint_kot" })).not.toBeInTheDocument();
    });

    it("shows the server's reason when the reprint fails", async () => {
      vi.mocked(reprintKot).mockRejectedValueOnce(new Error("No KOT reprint printers configured"));
      mockPosStore.posProfile = { name: "POS-001", enable_kot_reprint: 1 };
      mockRootStoreState.selectedOrder = unbilledOrder;

      renderPage();
      openMenu();
      fireEvent.click(screen.getByRole("button", { name: "cart.reprint_kot" }));

      await waitFor(() => {
        expect(showToast.error).toHaveBeenCalledWith("No KOT reprint printers configured");
      });
      expect(showToast.success).not.toHaveBeenCalled();
    });
  });

  describe("Edit order", () => {
    it("loads the saved invoice rows into the POS cart and opens the register", async () => {
      const rows = [
        {
          name: "row-a",
          item_code: "LATTE",
          item_name: "Latte",
          description: "",
          item_group: "Beverages",
          image: "",
          qty: 2,
          comment: "hot",
          reservation_line_key: "LATTE|||15||0",
          rate: 15,
          amount: 30,
          discount_percentage: 0,
          discount_amount: 0,
        },
        {
          name: "row-b",
          item_code: "LATTE",
          item_name: "Latte",
          description: "",
          item_group: "Beverages",
          image: "",
          qty: 1,
          comment: "",
          reservation_line_key: "LATTE|||15||1",
          rate: 15,
          amount: 15,
          discount_percentage: 0,
          discount_amount: 0,
        },
      ];
      mockRootStoreState.selectedOrder = {
        name: "ACC-PSINV-0002",
        status: "Unbilled",
        invoice_printed: 0,
        rounded_total: 45,
      } as any;

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          message: {
            name: "ACC-PSINV-0002",
            modified: "2026-12-28 10:00:00.000001",
            order_type: "Dine In",
            customer: "CUST-1",
            customer_name: "Walk-in",
            mobile_number: "",
            restaurant_table: null,
            // no_of_pax is a Data field, so the server sends text
            no_of_pax: "4",
            custom_comments: "Birthday",
            items: rows,
          },
        }),
      } as unknown as Response);

      try {
        renderPage();
        openMenu();
        fireEvent.click(screen.getByRole("button", { name: "orders.edit_order" }));

        await waitFor(() => {
          expect(navigateMock).toHaveBeenCalledWith("/register");
        });
        expect(mockPosStore.restoreOrderForEdit).toHaveBeenCalledWith(
          expect.objectContaining({ name: "ACC-PSINV-0002", no_of_pax: "4", custom_comments: "Birthday", items: rows }),
        );
        expect(fetchSpy).toHaveBeenCalledWith(
          expect.stringContaining("name=ACC-PSINV-0002")
        );
      } finally {
        fetchSpy.mockRestore();
        mockRootStoreState.selectedOrder = null;
      }
    });

    it("leaves the register alone when the page was left before the order arrived", async () => {
      mockRootStoreState.selectedOrder = { ...bill, name: "ACC-PSINV-0004" } as never;
      let arrive: (value: unknown) => void = () => undefined;
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(new Promise((resolve) => (arrive = resolve as never)));
      try {
        const page = renderPage();
        openMenu();
        fireEvent.click(screen.getByRole("button", { name: "orders.edit_order" }));
        page.unmount();
        await act(async () => arrive({ ok: true, json: async () => ({ message: { name: "ACC-PSINV-0004", items: [] } }) }));
        expect(mockPosStore.restoreOrderForEdit).not.toHaveBeenCalled();
        expect(navigateMock).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
        mockRootStoreState.selectedOrder = null;
      }
    });

    it("hands an aggregator order to the same restore", async () => {
      mockRootStoreState.selectedOrder = { ...bill, name: "ACC-PSINV-0003" } as never;
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          message: {
            name: "ACC-PSINV-0003",
            order_type: "Aggregators",
            customer: "Talabat",
            custom_aggregator_id: "Talabat",
            items: [],
          },
        }),
      } as unknown as Response);
      try {
        renderPage();
        openMenu();
        fireEvent.click(screen.getByRole("button", { name: "orders.edit_order" }));
        await waitFor(() => expect(navigateMock).toHaveBeenCalledWith("/register"));
        expect(mockPosStore.restoreOrderForEdit).toHaveBeenCalledWith(
          expect.objectContaining({ order_type: "Aggregators", custom_aggregator_id: "Talabat" }),
        );
      } finally {
        fetchSpy.mockRestore();
        mockRootStoreState.selectedOrder = null;
      }
    });
  });
});
