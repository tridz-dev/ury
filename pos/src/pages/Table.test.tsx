import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import Table from "./Table";
import { getTableOrder } from "../lib/order-api";
import { isUserRestrictedFromTableOrders } from "@ury/core";
import { t } from "../i18n";
import { takeTurn } from "../lib/register-turn";

const subscribeTableOccupancyMock = vi.hoisted(() => vi.fn());

// Mock the API calls
const getRoomsMock = vi.fn();
const getTablesMock = vi.fn();
const getTableCountMock = vi.fn();
const renderGroupsMock = vi.hoisted(() => vi.fn());
const checkTableReservationMock = vi.fn();
const showToastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("../lib/table-api", () => ({
  getRooms: (...args: any[]) => getRoomsMock(...args),
  getTables: (...args: any[]) => getTablesMock(...args),
  getTableCount: (...args: any[]) => getTableCountMock(...args),
  getVacantTablesForBranch: vi.fn().mockResolvedValue([]),
  mergeTablesBatch: vi.fn().mockResolvedValue(undefined),
  unmergeTables: vi.fn().mockResolvedValue(undefined),
  getActiveReservations: vi.fn().mockResolvedValue([]),
  checkTableReservation: (...args: any[]) => checkTableReservationMock(...args),
  createTableReservation: vi.fn().mockResolvedValue({}),
  getBranchReservationSettings: vi.fn().mockResolvedValue({
    enable_reservation: 0,
    buffer_time: 30,
    grace_period: 15,
    avg_table_time_last_day: 0,
    avg_table_time_last_week: 0,
    calculated_duration: 90,
  }),
}));

// Mock table utilities
vi.mock("../lib/table-utils", () => ({
  getMergeGroupMembers: vi.fn(() => []),
  formatMergedTableLabelFromGroup: vi.fn(() => ""),
  getTableRenderGroups: (tables: any[]) => renderGroupsMock(tables),
  sortTablesByMergeGroups: (tables: any[]) => tables,
  formatReservationTime: vi.fn(() => ""),
  isReservationLockWindowActive: vi.fn(() => false),
  isTableDisabled: (table: any) => Number(table?.disabled) === 1,
  isOperationalTableVisible: (table: any) =>
    table.occupied === 1 || Number(table?.disabled) !== 1,
  filterOperationalTables: (tables: any[]) =>
    tables.filter(
      (table: any) => table.occupied === 1 || Number(table?.disabled) !== 1
    ),
}));

// Mock order API
vi.mock("../lib/order-api", () => ({
  getTableOrder: vi.fn().mockResolvedValue({ message: null }),
  captainTransfer: vi.fn().mockResolvedValue(undefined),
  tableTransfer: vi.fn().mockResolvedValue(undefined),
}));

// Mock print API
vi.mock("../lib/print", () => ({
  printOrder: vi.fn().mockResolvedValue(undefined),
}));

const getPOSInvoicesMock = vi.fn();
vi.mock("../lib/invoice-api", () => ({
  resolvePrintFormat: vi.fn(() => "Thermal"),
  getPOSInvoices: (...args: any[]) => getPOSInvoicesMock(...args),
  payableTotal: (order: any) => order.rounded_total || order.grand_total,
}));

// Mock stores
const mockPosStore = {
  posProfile: { name: "POS-001", branch: "Kozhikode", print_format: "Thermal" },
  setSelectedTable: vi.fn(),
  setSelectedOrderType: vi.fn(),
};

const mockRootStore = {
  user: { name: "user1", roles: [] },
};

vi.mock("../store/pos-store", () => ({
  usePOSStore: () => mockPosStore,
}));

vi.mock("../store/root-store", () => ({
  useRootStore: () => mockRootStore,
}));

// Mock react-router-dom
const navigateMock = vi.fn();
vi.mock("react-router-dom", () => ({
  useNavigate: () => navigateMock,
}));

// Mock core functions
vi.mock("@ury/core", async () => {
  const actual = await vi.importActual<typeof import("@ury/core")>("@ury/core");
  return {
    ...actual,
    formatCurrency: (amount: number) => `Rs. ${amount}`,
    canCaptainTransfer: vi.fn(() => false),
    canTableTransfer: vi.fn(() => true),
    isUserRestrictedFromTableOrders: vi.fn(() => false),
    subscribeTableOccupancy: (...args: unknown[]) => subscribeTableOccupancyMock(...args),
  };
});

// Mock UI components
vi.mock("@ury/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ury/ui")>()),
  Spinner: () => <div data-testid="spinner">Loading...</div>,
  Button: ({ children, onClick, ...props }: any) => (
    <button onClick={onClick} {...props}>
      {children}
    </button>
  ),
  Badge: ({ children }: any) => <span data-testid="badge">{children}</span>,
  showToast: showToastMock,
  Card: ({ children }: any) => <div data-testid="card">{children}</div>,
  CardContent: ({ children }: any) => <div>{children}</div>,
  EmptyState: ({ title, action }: any) => (
    <div>
      <p>{title}</p>
      {action && <button onClick={action.onClick}>{action.label}</button>}
    </div>
  ),
}));

// Mock dialog components
vi.mock("../components/TableMergeDialog", () => ({
  default: () => <div data-testid="merge-dialog" />,
}));

vi.mock("../components/TableUnmergeDialog", () => ({
  default: () => <div data-testid="unmerge-dialog" />,
}));

vi.mock("../components/TableTransferDialog", () => ({
  default: () => <div data-testid="transfer-dialog" />,
}));

vi.mock("../components/CaptainTransferDialog", () => ({
  default: () => <div data-testid="captain-transfer-dialog" />,
}));

vi.mock("../components/TableCard", () => ({
  default: ({ table, onNavigate, canOpen, bills = [], noOrder, onPay, hideAmounts, notice }: any) => (
    <div data-testid={`table-${table.name}`} onClick={onNavigate}>
      {table.name}
      <span>{table.occupied === 1 ? "Occupied" : "Available"}</span>
      {canOpen ? null : <span>cannot open</span>}
      {noOrder ? <span>no order</span> : null}
      {hideAmounts ? <span>amounts hidden</span> : null}
      {notice ? <span role="alert">{notice}</span> : null}
      {onPay &&
        (bills.length ? bills : table.occupied === 1 && !noOrder ? [undefined] : []).map((bill: any) => (
          <button
            key={bill?.name ?? "pay"}
            onClick={(event) => {
              event.stopPropagation();
              onPay(bill);
            }}
          >
            {`pay ${table.name} ${bill ? `${bill.name} ${bill.amount} ${bill.printed}` : ""}`}
          </button>
        ))}
    </div>
  ),
  TABLE_STATE_STYLES: {},
  formatClockTime: () => "",
}));

vi.mock("../components/LayoutView", () => ({
  default: () => <div data-testid="layout-view" />,
}));

vi.mock("../components/MergeLinkConnector", () => ({
  default: () => null,
}));

// Mock i18n
vi.mock("../i18n", () => ({
  t: (key: string) => key,
}));

// Mock data constants
vi.mock("../data/order-types", () => ({
  DINE_IN: "DINE_IN",
}));

describe("Table View", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkTableReservationMock.mockResolvedValue(null);
    renderGroupsMock.mockImplementation((tables: any[]) => tables.map((t) => [t]));
    getPOSInvoicesMock.mockResolvedValue({ invoices: [], hasMore: false });
    subscribeTableOccupancyMock.mockReturnValue(vi.fn());
    getRoomsMock.mockResolvedValue([
      { name: "Main Hall", branch: "Kozhikode" },
      { name: "VIP", branch: "Kozhikode" },
    ]);
    getTableCountMock.mockResolvedValue(5);
    getTablesMock.mockResolvedValue([
      { name: "T1", occupied: 0, restaurant_room: "Main Hall" },
      { name: "T2", occupied: 1, restaurant_room: "Main Hall" },
    ]);
  });

  it("renders the table view page", async () => {
    render(<Table />);

    await waitFor(() => {
      expect(screen.getByText("Main Hall")).toBeInTheDocument();
    });
  });

  it("shows loading spinner while fetching rooms", () => {
    getRoomsMock.mockImplementationOnce(() => new Promise(() => {})); // Never resolves

    render(<Table />);

    expect(screen.getAllByTestId("spinner").length).toBeGreaterThan(0);
  });

  it("displays rooms as tab buttons", async () => {
    render(<Table />);

    await waitFor(() => {
      expect(screen.getByText("Main Hall")).toBeInTheDocument();
      expect(screen.getByText("VIP")).toBeInTheDocument();
    });
  });

  it("shows no table count on the room tabs", async () => {
    render(<Table />);

    await waitFor(() => expect(screen.getByRole("button", { name: "VIP" })).toBeInTheDocument());
    expect(screen.queryByTestId("badge")).not.toBeInTheDocument();
    expect(getTableCountMock).not.toHaveBeenCalled();
  });

  it("lists tables in use before free ones, which have their own group", async () => {
    render(<Table />);

    const free = await screen.findByRole("region", { name: "tables.available" });
    expect(free).toContainElement(screen.getByTestId("table-T1"));
    expect(free).not.toContainElement(screen.getByTestId("table-T2"));
    expect(screen.getByTestId("table-T2").compareDocumentPosition(free)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows a merged group as one card", async () => {
    getTablesMock.mockResolvedValue([
      { name: "T8", occupied: 0, restaurant_room: "Main Hall", merged_with: "T9" },
      { name: "T9", occupied: 1, restaurant_room: "Main Hall", merged_with: "T8" },
    ]);
    renderGroupsMock.mockImplementation((tables: any[]) => (tables.length ? [tables] : []));
    render(<Table />);

    await waitFor(() => expect(screen.getByTestId("table-T9")).toBeInTheDocument());
    expect(screen.queryByTestId("table-T8")).not.toBeInTheDocument();
  });

  it("says on the card why a reserved table did not open, without a toast", async () => {
    checkTableReservationMock.mockResolvedValue({
      status: "Confirmed",
      is_lock_window_active: true,
      reserved_at: "2026-12-02 01:00:00",
    });
    render(<Table />);

    await userEvent.click(await screen.findByTestId("table-T1"));

    const card = screen.getByTestId("table-T1");
    await waitFor(() => expect(card).toHaveTextContent("tables.reserved_choose_another"));
    expect(navigateMock).not.toHaveBeenCalled();
    expect(showToastMock.error).not.toHaveBeenCalled();
    expect(showToastMock.warning).not.toHaveBeenCalled();
  });

  it("loads tables when a room is selected", async () => {
    render(<Table />);

    await waitFor(() => {
      expect(screen.getByTestId("table-T1")).toBeInTheDocument();
      expect(screen.getByTestId("table-T2")).toBeInTheDocument();
    });
  });

  it("shows loading spinner while fetching tables", async () => {
    getTablesMock.mockImplementationOnce(() => new Promise(() => {})); // Never resolves

    render(<Table />);

    await waitFor(() => {
      expect(screen.queryByTestId("spinner")).toBeInTheDocument();
    });
  });

  it("handles table navigation", async () => {
    const user = userEvent.setup();
    render(<Table />);

    await waitFor(() => {
      expect(screen.getByTestId("table-T1")).toBeInTheDocument();
    });

    await user.click(screen.getByTestId("table-T1"));

    expect(mockPosStore.setSelectedTable).toHaveBeenCalledWith("T1", "Main Hall");
    expect(mockPosStore.setSelectedOrderType).toHaveBeenCalled();
    expect(navigateMock).toHaveBeenCalledWith("/register");
  });

  describe("a tap whose table is still being checked", () => {
    const answers: Record<string, () => void> = {};
    const tap = async (...tables: string[]) => {
      vi.mocked(getTableOrder).mockImplementation(
        (table) => new Promise((resolve) => (answers[table] = () => resolve({ message: null }))),
      );
      const page = render(<Table />);
      for (const table of tables) await userEvent.click(await screen.findByTestId(`table-${table}`));
      return page;
    };
    const answer = (table: string) => act(async () => answers[table]());
    afterEach(() => void vi.mocked(getTableOrder).mockResolvedValue({ message: null }));

    it("opens nothing once the page was left", async () => {
      (await tap("T1")).unmount();
      await answer("T1");
      expect(mockPosStore.setSelectedTable).not.toHaveBeenCalled();
      expect(navigateMock).not.toHaveBeenCalled();
    });

    it("opens nothing once the register has changed", async () => {
      await tap("T1");
      takeTurn();
      await answer("T1");
      expect(mockPosStore.setSelectedOrderType).not.toHaveBeenCalled();
    });

    it("opens the table tapped last, whichever answers first", async () => {
      await tap("T1", "T2");
      await answer("T2");
      await answer("T1");
      expect(mockPosStore.setSelectedTable.mock.calls).toEqual([["T2", "Main Hall"]]);
    });
  });

  it("displays layout view button", async () => {
    render(<Table />);

    await waitFor(() => {
      const layoutButton = screen.getByText(/layout_view/i);
      expect(layoutButton).toBeInTheDocument();
    });
  });

  it("shows merge dialog component", async () => {
    render(<Table />);

    await waitFor(() => {
      expect(screen.getByTestId("merge-dialog")).toBeInTheDocument();
    });
  });

  it("shows transfer dialog component", async () => {
    render(<Table />);

    await waitFor(() => {
      expect(screen.getByTestId("transfer-dialog")).toBeInTheDocument();
    });
  });

  it("shows empty state when no tables found", async () => {
    getTablesMock.mockResolvedValueOnce([]);

    render(<Table />);

    await waitFor(() => {
      expect(screen.getByText(/tables.no_tables_found/i)).toBeInTheDocument();
    });
  });

  it("hides disabled free tables but keeps disabled occupied tables on the floor grid", async () => {
    getTablesMock.mockResolvedValue([
      { name: "T1", occupied: 0, restaurant_room: "Main Hall" },
      { name: "T2", occupied: 0, disabled: 1, restaurant_room: "Main Hall" },
      { name: "T3", occupied: 1, disabled: 1, restaurant_room: "Main Hall" },
    ]);

    render(<Table />);

    await waitFor(() => {
      expect(screen.getByTestId("table-T1")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("table-T2")).not.toBeInTheDocument();
    // Disabled but occupied: the open order must stay reachable for settlement.
    expect(screen.getByTestId("table-T3")).toBeInTheDocument();
  });

  it("brings a re-enabled table back after refresh", async () => {
    const user = userEvent.setup();
    getTablesMock
      .mockResolvedValueOnce([
        { name: "T1", occupied: 0, disabled: 1, restaurant_room: "Main Hall" },
      ])
      .mockResolvedValueOnce([
        { name: "T1", occupied: 0, disabled: 0, restaurant_room: "Main Hall" },
      ]);

    render(<Table />);

    await waitFor(() => {
      expect(screen.queryByTestId("table-T1")).not.toBeInTheDocument();
    });

    // Re-selecting the current room forces a fresh load (useCache: false),
    // the same path the refresh buttons take.
    await user.click(screen.getByText("Main Hall"));

    await waitFor(() => {
      expect(screen.getByTestId("table-T1")).toBeInTheDocument();
    });
    expect(getTablesMock).toHaveBeenCalledTimes(2);
  });

  it("updates only the affected table and reconciles on realtime recovery", async () => {
    const unsubscribe = vi.fn();
    subscribeTableOccupancyMock.mockReturnValue(unsubscribe);
    const { unmount } = render(<Table />);

    await waitFor(() => {
      expect(screen.getByTestId("table-T1")).toBeInTheDocument();
    });
    const [handleUpdate, reconcile] = subscribeTableOccupancyMock.mock.calls[0];
    act(() => {
      handleUpdate({
        name: "T1",
        occupied: 1,
        latest_invoice_time: "11:32:10",
        restaurant_room: "Main Hall",
        branch: "Kozhikode",
        disabled: 0,
      });
    });

    expect(within(screen.getByTestId("table-T1")).getByText("Occupied")).toBeInTheDocument();
    expect(within(screen.getByTestId("table-T2")).getByText("Occupied")).toBeInTheDocument();

    const loadsBeforeReconnect = getTablesMock.mock.calls.length;
    act(() => reconcile());
    await waitFor(() => {
      expect(getTablesMock.mock.calls.length).toBeGreaterThan(loadsBeforeReconnect);
    });
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  const bill = (name: string, table: string, amount: number, printed: number) => ({
    name,
    restaurant_table: table,
    rounded_total: amount,
    invoice_printed: printed,
  });
  const billsAre = (...invoices: ReturnType<typeof bill>[]) =>
    getPOSInvoicesMock.mockImplementation(async ({ status }: { status: string }) => ({
      invoices: invoices.filter((row) => (status === "Draft") === (row.invoice_printed === 1)),
      hasMore: false,
    }));

  it("goes from a table to its payment in one tap, printed or not", async () => {
    billsAre(bill("INV-2", "T2", 105, 0), bill("INV-1", "T1", 40, 1));
    const user = userEvent.setup();
    render(<Table />);

    await user.click(await screen.findByText("pay T2 INV-2 105 false"));
    expect(navigateMock).toHaveBeenLastCalledWith("/orders/INV-2/pay", { state: { from: "/tables" } });

    // A printed bill has released its table, so the table reads as free.
    await user.click(screen.getByText("pay T1 INV-1 40 true"));
    expect(navigateMock).toHaveBeenLastCalledWith("/orders/INV-1/pay", { state: { from: "/tables" } });
    expect(mockPosStore.setSelectedTable).not.toHaveBeenCalled();
  });

  it("looks the bill up on tap when the order lists fail", async () => {
    getPOSInvoicesMock.mockRejectedValue(new Error("offline"));
    vi.mocked(getTableOrder).mockResolvedValue({ message: { name: "INV-9" } } as any);
    const user = userEvent.setup();
    render(<Table />);

    await user.click(await screen.findByRole("button", { name: /pay T2/ }));

    expect(navigateMock).toHaveBeenCalledWith("/orders/INV-9/pay", { state: { from: "/tables" } });
  });

  it("marks an occupied table with no bill, and still opens it", async () => {
    vi.mocked(getTableOrder).mockResolvedValue({ message: null } as any);
    const user = userEvent.setup();
    render(<Table />);

    expect(await screen.findByText("no order")).toBeInTheDocument();
    await user.click(screen.getByTestId("table-T2"));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith("/register"));
  });

  it("does not claim a table has no bill when the list is cut short", async () => {
    getPOSInvoicesMock.mockResolvedValue({ invoices: [], hasMore: true });
    render(<Table />);

    expect(await screen.findByRole("button", { name: /pay T2/ })).toBeInTheDocument();
    expect(screen.queryByText("no order")).not.toBeInTheDocument();
  });

  it("offers no payment to a role that takes none, and no opening to one that takes no table orders", async () => {
    mockPosStore.posProfile = {
      ...mockPosStore.posProfile,
      role_allowed_for_billing: [{ role: "URY Cashier" }],
    } as any;
    vi.mocked(isUserRestrictedFromTableOrders).mockReturnValue(true);
    render(<Table />);

    await screen.findByTestId("table-T2");
    expect(screen.queryByRole("button", { name: /pay T2/ })).not.toBeInTheDocument();
    expect(screen.getAllByText("cannot open")).toHaveLength(2);
    vi.mocked(isUserRestrictedFromTableOrders).mockReturnValue(false);
    delete (mockPosStore.posProfile as any).role_allowed_for_billing;
  });

  it.each([
    ["rooms", getRoomsMock, "tables.failed_to_load_rooms"],
    ["tables", getTablesMock, "tables.failed_to_load_tables"],
  ])("offers Retry when %s fail to load, never an empty floor", async (_what, mock, key) => {
    mock.mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    render(<Table />);

    expect(await screen.findByText(t(key))).toBeInTheDocument();
    expect(screen.queryByText(t("tables.no_tables_found"))).not.toBeInTheDocument();
    expect(screen.queryByText(t("tables.no_rooms_for_branch"))).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: t("common.retry") }));

    expect(await screen.findByTestId("table-T1")).toBeInTheDocument();
  });
});
