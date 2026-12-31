import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import TableCard from "./TableCard";
import type { Table } from "../lib/table-api";

vi.mock("./TableActionsMenu", () => ({
  default: () => <div data-testid="actions-menu">Menu</div>,
}));

vi.mock("../i18n", () => ({
  getActiveLanguage: () => "en",
  t: (key: string, params?: any) => {
    if (params?.amount) return `${key} ${params.amount}`;
    if (params?.count !== undefined) return `${key} ${params.count}`;
    if (params?.minutes !== undefined) return `${key} ${params.minutes}`;
    if (params?.tables) return `Merged with ${params.tables}`;
    return key;
  },
}));

vi.mock("@ury/core", () => ({
  formatCurrency: (amount: number) => `Rs. ${amount}`,
}));

const mockTable: Table = {
  name: "Table-1",
  occupied: 0,
  no_of_seats: 4,
  restaurant_room: "Main Hall",
  latest_invoice_time: "10:00:00",
  table_shape: "Rectangle",
  is_take_away: 0,
  branch: "Main Branch",
  company: "Test Company",
};

const props = {
  menuOpen: false,
  onMenuOpenChange: () => {},
  onMerge: () => {},
  onUnmerge: () => {},
  onNavigate: () => {},
  onPrint: () => {},
  isPrinting: false,
};

describe("TableCard", () => {
  it("renders table information", () => {
    render(
      <TableCard
        table={mockTable}
        menuOpen={false}
        onMenuOpenChange={() => {}}
        onMerge={() => {}}
        onUnmerge={() => {}}
        onNavigate={() => {}}
        onPrint={() => {}}
        isPrinting={false}
      />
    );

    expect(screen.getByText("Table-1")).toBeInTheDocument();
    expect(screen.getByText("reservations.seats 4")).toHaveClass("text-13");
  });

  it("keeps a free table quiet and short: name and seats, no badge", () => {
    const { container } = render(<TableCard {...props} table={mockTable} />);

    expect(screen.queryByText("tables.available")).not.toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass("min-h-[4.5rem]", "border", "border-border", "bg-card");
    expect(screen.getByRole("button", { name: /tables.open_order: Table-1, tables.available/ })).toBeInTheDocument();
    expect(container.querySelector("svg")).not.toBeInTheDocument();
  });

  it("shows occupied badge for occupied table", () => {
    const occupiedTable = { ...mockTable, occupied: 1 };
    render(
      <TableCard
        table={occupiedTable}
        menuOpen={false}
        onMenuOpenChange={() => {}}
        onMerge={() => {}}
        onUnmerge={() => {}}
        onNavigate={() => {}}
        onPrint={() => {}}
        isPrinting={false}
      />
    );

    expect(screen.getByText(/tables.occupied/i)).toBeInTheDocument();
  });

  it("shows pay and print buttons for occupied table", () => {
    render(<TableCard {...props} table={{ ...mockTable, occupied: 1 }} onPay={() => {}} />);

    expect(screen.getByRole("button", { name: "tables.pay" })).toHaveClass("h-11", "text-sm", "flex-[3]");
    expect(screen.getByRole("button", { name: "payment.print_bill" })).toHaveClass("h-11", "flex-[2]");
  });

  it("does not show pay and print buttons for available table", () => {
    render(<TableCard {...props} table={mockTable} onPay={() => {}} />);

    expect(screen.queryByText("tables.pay")).not.toBeInTheDocument();
    expect(screen.queryByText("payment.print_bill")).not.toBeInTheDocument();
  });

  it("calls onNavigate when available table is clicked", async () => {
    const handleNavigate = vi.fn();
    render(
      <TableCard
        table={mockTable}
        menuOpen={false}
        onMenuOpenChange={() => {}}
        onMerge={() => {}}
        onUnmerge={() => {}}
        onNavigate={handleNavigate}
        onPrint={() => {}}
        isPrinting={false}
      />
    );

    const cardElement = screen.getByRole("button", { name: /tables.open_order: Table-1/ });
    await userEvent.click(cardElement);

    expect(handleNavigate).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1])("opens a table (occupied %i) from the keyboard", async (occupied) => {
    const handleNavigate = vi.fn();
    render(<TableCard {...props} table={{ ...mockTable, occupied }} onNavigate={handleNavigate} />);

    await userEvent.tab();
    expect(screen.getByRole("button", { name: /tables.open_order: Table-1/ })).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    expect(handleNavigate).toHaveBeenCalledTimes(1);
  });

  it("is not a button for a role that takes no table orders", () => {
    render(<TableCard {...props} table={mockTable} canOpen={false} />);

    expect(screen.queryByRole("button", { name: /tables.open_order/ })).not.toBeInTheDocument();
  });

  it("pays in one tap without also opening the table", async () => {
    const onPay = vi.fn();
    const onNavigate = vi.fn();
    const bill = { name: "INV-1", amount: 105, printed: false, paidOnline: 0 };
    render(
      <TableCard {...props} table={{ ...mockTable, occupied: 1 }} bills={[bill]} onPay={onPay} onNavigate={onNavigate} />
    );

    expect(screen.getByText("Rs. 105")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "tables.pay" }));

    expect(onPay).toHaveBeenCalledWith(bill);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("says a free table with a printed bill has one, and names each bill's amount when there are two", () => {
    render(
      <TableCard
        {...props}
        table={mockTable}
        bills={[
          { name: "INV-1", amount: 105, printed: true, paidOnline: 0 },
          { name: "INV-2", amount: 45, printed: true, paidOnline: 0 },
        ]}
        onPay={() => {}}
      />
    );

    expect(screen.getByText("tables.bill_printed")).toBeInTheDocument();
    expect(screen.queryByText("tables.available")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "payment.pay_button Rs. 105" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "payment.pay_button Rs. 45" })).toBeInTheDocument();
  });

  it("never says Pay for a bill fully paid online", () => {
    render(
      <TableCard
        {...props}
        table={mockTable}
        bills={[{ name: "INV-1", amount: 105, printed: true, paidOnline: 105 }]}
        onPay={() => {}}
      />
    );

    expect(screen.getByRole("button", { name: "paid_online.close_bill" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pay/i })).not.toBeInTheDocument();
  });

  it("shows no amounts to a role they are hidden from", () => {
    render(
      <TableCard
        {...props}
        table={{ ...mockTable, occupied: 1 }}
        bills={[{ name: "INV-1", amount: 105, printed: false, paidOnline: 0 }]}
        onPay={() => {}}
        hideAmounts
      />
    );

    expect(screen.queryByText(/105/)).not.toBeInTheDocument();
  });

  it("explains an occupied table with no order, and offers neither pay nor print", () => {
    render(<TableCard {...props} table={{ ...mockTable, occupied: 1 }} noOrder onPay={() => {}} />);

    expect(screen.getByText("tables.no_order_hint")).toBeInTheDocument();
    expect(screen.queryByText("tables.pay")).not.toBeInTheDocument();
    expect(screen.queryByText("payment.print_bill")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /tables.open_order/ })).toBeInTheDocument();
  });

  it("tells the states apart by fill and words on the same thin border", () => {
    const { container, rerender } = render(<TableCard {...props} table={{ ...mockTable, occupied: 1 }} />);
    expect(container.firstElementChild).toHaveClass("border", "bg-warning-tint");
    expect(screen.getByText("tables.occupied")).toHaveClass("text-13");

    rerender(
      <TableCard {...props} table={mockTable} bills={[{ name: "I", amount: 1, printed: true, paidOnline: 0 }]} />
    );
    expect(container.firstElementChild).toHaveClass("border", "bg-primary-tint");
    expect(container.firstElementChild!.className).not.toMatch(/border-(2|4|double|dashed)/);
  });

  it("says why it did not open", () => {
    render(<TableCard {...props} table={mockTable} notice="Reserved, pick another" />);

    expect(screen.getByRole("alert")).toHaveTextContent("Reserved, pick another");
  });

  it("titles a merged group with its tables", () => {
    render(<TableCard {...props} table={mockTable} mergeGroupLabel="Table-1 + Table-2" />);

    expect(screen.getByText("Table-1 + Table-2")).toHaveClass("text-xl");
    expect(screen.queryByText("Table-1")).not.toBeInTheDocument();
  });

  it("shows printing state in print button", () => {
    const occupiedTable = { ...mockTable, occupied: 1 };
    render(
      <TableCard
        table={occupiedTable}
        menuOpen={false}
        onMenuOpenChange={() => {}}
        onMerge={() => {}}
        onUnmerge={() => {}}
        onNavigate={() => {}}
        onPrint={() => {}}
        isPrinting={true}
      />
    );

    expect(screen.getByText("pos_ui.printing")).toBeInTheDocument();
  });

  it("renders take away badge when applicable", () => {
    const takeAwayTable = { ...mockTable, is_take_away: 1 };
    render(
      <TableCard
        table={takeAwayTable}
        menuOpen={false}
        onMenuOpenChange={() => {}}
        onMerge={() => {}}
        onUnmerge={() => {}}
        onNavigate={() => {}}
        onPrint={() => {}}
        isPrinting={false}
      />
    );

    expect(screen.getByText("pos_ui.take_away")).toBeInTheDocument();
  });

  it("keeps long table names fully visible and wrapping, outside the status badge row", () => {
    const longNameTable = { ...mockTable, name: "Takeaway Counter 12", occupied: 1 };
    render(
      <TableCard
        table={longNameTable}
        menuOpen={false}
        onMenuOpenChange={() => {}}
        onMerge={() => {}}
        onUnmerge={() => {}}
        onNavigate={() => {}}
        onPrint={() => {}}
        isPrinting={false}
      />
    );

    const nameElement = screen.getByText("Takeaway Counter 12");
    expect(nameElement).toBeInTheDocument();
    expect(nameElement).toHaveClass("break-words");
    expect(nameElement).not.toHaveClass("truncate");
    expect(nameElement).not.toHaveClass("shrink-0");

    const headerRow = nameElement.parentElement!;
    expect(headerRow.contains(screen.getByText("tables.occupied"))).toBe(false);
  });

  it("counts the time seated across midnight", () => {
    render(
      <TableCard
        {...props}
        table={{ ...mockTable, occupied: 1, latest_invoice_time: "23:45:00" }}
        nowMs={new Date(2026, 11, 2, 0, 30).getTime()}
      />
    );

    expect(screen.getByText("tables.seated_minutes 45")).toBeInTheDocument();
  });
});
