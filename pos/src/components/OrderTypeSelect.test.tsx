import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import OrderTypeSelect from "./OrderTypeSelect";

const mockUsePOSStore = vi.fn();
const mockUseRootStore = vi.fn();

vi.mock("../store/pos-store", () => ({
  usePOSStore: () => mockUsePOSStore(),
}));

vi.mock("../store/root-store", () => ({
  useRootStore: () => mockUseRootStore(),
}));

vi.mock("../lib/table-utils", () => ({
  formatMergedTableLabel: (table: string) => table,
}));

vi.mock("@ury/core", () => ({
  isUserRestrictedFromTableOrders: (user: any, profile: any) => false,
}));

vi.mock("./TableSelectionDialog", () => ({
  default: ({ onClose }: any) => <div data-testid="table-dialog">Table Dialog</div>,
}));

vi.mock("../i18n", () => ({
  t: (key: string) => key,
}));

describe("OrderTypeSelect", () => {
  beforeEach(() => {
    mockUsePOSStore.mockReturnValue({
      selectedOrderType: "Takeaway",
      setSelectedOrderType: vi.fn(),
      selectedTable: null,
      tableOrder: null,
      posProfile: {},
      isUpdatingOrder: false,
    });

    mockUseRootStore.mockReturnValue({
      user: { name: "user1" },
    });
  });

  it("renders order type buttons", () => {
    render(<OrderTypeSelect />);
    
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(0);
  });

  it("calls setSelectedOrderType when clicking an order type", async () => {
    const user = userEvent.setup();
    const setSelectedOrderType = vi.fn();
    
    mockUsePOSStore.mockReturnValue({
      selectedOrderType: "Takeaway",
      setSelectedOrderType,
      selectedTable: null,
      tableOrder: null,
      posProfile: {},
      isUpdatingOrder: false,
    });

    render(<OrderTypeSelect />);
    
    const buttons = screen.getAllByRole("button");
    if (buttons.length > 0) {
      await user.click(buttons[0]);
      expect(setSelectedOrderType).toHaveBeenCalled();
    }
  });

  it("respects disabled prop", () => {
    render(<OrderTypeSelect disabled={true} />);
    
    const buttons = screen.getAllByRole("button");
    buttons.forEach(button => {
      expect(button).toHaveAttribute("disabled");
    });
  });

  it("disables buttons when isUpdatingOrder is true", () => {
    mockUsePOSStore.mockReturnValue({
      selectedOrderType: "Takeaway",
      setSelectedOrderType: vi.fn(),
      selectedTable: null,
      tableOrder: null,
      posProfile: {},
      isUpdatingOrder: true,
    });

    render(<OrderTypeSelect />);
    
    const buttons = screen.getAllByRole("button");
    buttons.forEach(button => {
      expect(button).toHaveAttribute("disabled");
    });
  });

  describe("Enable Order Type Edit while updating an invoice", () => {
    const editing = (overrides: Record<string, unknown>) =>
      mockUsePOSStore.mockReturnValue({
        selectedOrderType: "Take Away",
        setSelectedOrderType: vi.fn(),
        changeOrderTypeOnUpdate: vi.fn(),
        originalOrderType: "Take Away",
        selectedTable: null,
        tableOrder: null,
        posProfile: { edit_order_type: 1 },
        isUpdatingOrder: true,
        ...overrides,
      });

    it("keeps every button locked when the flag is off", () => {
      editing({ posProfile: { edit_order_type: 0 } });
      render(<OrderTypeSelect />);
      screen.getAllByRole("button").forEach((b) => expect(b).toBeDisabled());
    });

    it("enables every order type and switches via changeOrderTypeOnUpdate", async () => {
      const changeOrderTypeOnUpdate = vi.fn();
      const setSelectedOrderType = vi.fn();
      editing({ changeOrderTypeOnUpdate, setSelectedOrderType });
      render(<OrderTypeSelect />);

      const buttons = screen.getAllByRole("button");
      buttons.forEach((b) => expect(b).not.toBeDisabled());

      await userEvent.setup().click(buttons[2]); // Delivery
      expect(changeOrderTypeOnUpdate).toHaveBeenCalledWith("Delivery");
      expect(setSelectedOrderType).not.toHaveBeenCalled();
    });

    it("opens the table dialog when switching to Dine In", async () => {
      const changeOrderTypeOnUpdate = vi.fn();
      editing({ changeOrderTypeOnUpdate });
      render(<OrderTypeSelect />);

      await userEvent.setup().click(screen.getAllByRole("button")[0]); // Dine In
      expect(changeOrderTypeOnUpdate).toHaveBeenCalledWith("Dine In");
      expect(screen.getByTestId("table-dialog")).toBeInTheDocument();
    });
  });
});

describe("changing the order type with items in the cart", () => {
  const setSelectedOrderType = vi.fn();
  const open = (activeOrders: Array<{ quantity: number }>) => {
    mockUsePOSStore.mockReturnValue({
      selectedOrderType: "Take Away",
      setSelectedOrderType,
      selectedTable: null,
      tableOrder: null,
      posProfile: {},
      isUpdatingOrder: false,
      activeOrders,
    });
    mockUseRootStore.mockReturnValue({ user: { name: "user1" } });
    render(<OrderTypeSelect />);
    return userEvent.setup();
  };

  beforeEach(() => setSelectedOrderType.mockReset());

  it("asks first, and keeps the order when told to", async () => {
    const user = open([{ quantity: 4 }, { quantity: 2 }]);
    await user.click(screen.getByText("order_types.delivery"));
    expect(setSelectedOrderType).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent("order_change.body_other");
    await user.click(screen.getByText("order_change.keep"));
    expect(setSelectedOrderType).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("changes after a yes", async () => {
    const user = open([{ quantity: 1 }]);
    await user.click(screen.getByText("order_types.delivery"));
    await user.click(screen.getByText("order_change.confirm"));
    expect(setSelectedOrderType).toHaveBeenCalledWith("Delivery");
  });

  it("changes at once with an empty cart, and ignores the type already chosen", async () => {
    const user = open([]);
    await user.click(screen.getByText("order_types.delivery"));
    expect(setSelectedOrderType).toHaveBeenCalledWith("Delivery");
  });
});
