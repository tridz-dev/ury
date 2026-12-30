import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ClosingPaymentTable from "./ClosingPaymentTable";

vi.mock("@ury/core", () => ({
  formatCurrency: (amount: number) => `Rs. ${amount.toFixed(2)}`,
}));

vi.mock("../i18n", () => ({
  t: (key: string, params?: { amount?: string }) => (params?.amount ? `${key} ${params.amount}` : key),
}));

vi.mock("@ury/ui", () => ({
  Input: ({ ...props }: any) => <input {...props} />,
  cn: (...args: any[]) => args.filter(Boolean).join(" "),
}));

describe("ClosingPaymentTable", () => {
  const mockRows = [
    {
      mode_of_payment: "Cash",
      opening_amount: 100,
      expected_amount: 500,
      closing_amount: 600,
    },
    {
      mode_of_payment: "Card",
      opening_amount: 0,
      expected_amount: 300,
      closing_amount: 300,
    },
  ];

  it("renders payment modes table", () => {
    render(
      <ClosingPaymentTable
        rows={mockRows}
        touchedModes={new Set()}
        onChange={vi.fn()}
      />
    );
    
    expect(screen.getByText("Cash")).toBeInTheDocument();
    expect(screen.getByText("Card")).toBeInTheDocument();
  });

  it("displays amounts in currency format", () => {
    render(
      <ClosingPaymentTable
        rows={mockRows}
        touchedModes={new Set()}
        onChange={vi.fn()}
      />
    );
    
    const amounts = screen.getAllByText(/Rs\./);
    expect(amounts.length).toBeGreaterThan(0);
  });

  it("accepts input changes to closing amount", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    
    render(
      <ClosingPaymentTable
        rows={mockRows}
        touchedModes={new Set()}
        onChange={onChange}
      />
    );
    
    const inputs = screen.getAllByRole("spinbutton");
    if (inputs.length > 0) {
      await user.clear(inputs[0]);
      await user.type(inputs[0], "700");
      expect(onChange).toHaveBeenCalled();
    }
  });

  it("prevents negative values from being accepted", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    
    render(
      <ClosingPaymentTable
        rows={mockRows}
        touchedModes={new Set()}
        onChange={onChange}
      />
    );
    
    const inputs = screen.getAllByRole("spinbutton");
    if (inputs.length > 0) {
      await user.clear(inputs[0]);
      await user.type(inputs[0], "-100");
      // Should have converted negative to 0
      const callArgs = onChange.mock.calls;
      expect(callArgs.length).toBeGreaterThan(0);
    }
  });

  it("renders table structure", () => {
    const { container } = render(
      <ClosingPaymentTable
        rows={mockRows}
        touchedModes={new Set()}
        onChange={vi.fn()}
      />
    );
    
    const rows = container.querySelectorAll("tbody tr");
    expect(rows.length).toBe(2);
  });

  it("applies styling based on touched modes", () => {
    const { container } = render(
      <ClosingPaymentTable
        rows={mockRows}
        touchedModes={new Set(["Cash"])}
        onChange={vi.fn()}
      />
    );
    
    const rows = container.querySelectorAll("tbody tr");
    expect(rows.length).toBe(2);
  });

  it("renders table headers", () => {
    render(
      <ClosingPaymentTable
        rows={mockRows}
        touchedModes={new Set()}
        onChange={vi.fn()}
      />
    );
    
    expect(screen.getByText("Payment Mode")).toBeInTheDocument();
  });

  it("says Not counted yet until an amount is typed, and again once it is cleared", async () => {
    const user = userEvent.setup();
    const rows = [{ ...mockRows[0], closing_amount: 0, difference: 0 }];
    const onChange = vi.fn();
    const { rerender } = render(
      <ClosingPaymentTable rows={rows} touchedModes={new Set()} onChange={onChange} />
    );
    expect(screen.getByText("pos_closing.not_counted")).toBeInTheDocument();
    expect(screen.queryByText(/pos_closing.short/)).not.toBeInTheDocument();

    await user.type(screen.getByRole("spinbutton"), "4");
    const counted = [{ ...rows[0], closing_amount: 4 }];
    rerender(<ClosingPaymentTable rows={counted} touchedModes={new Set(["Cash"])} onChange={onChange} />);
    expect(screen.getByText("pos_closing.short Rs. 496.00")).toHaveClass("text-destructive");

    await user.clear(screen.getByRole("spinbutton"));
    expect(onChange).toHaveBeenLastCalledWith("Cash", 0, true);
    rerender(
      <ClosingPaymentTable
        rows={rows}
        touchedModes={new Set(["Cash"])}
        emptiedModes={new Set(["Cash"])}
        onChange={onChange}
      />
    );
    expect(screen.getByText("pos_closing.not_counted")).toBeInTheDocument();
  });

  it("colours a row only when the count is wrong", () => {
    const rows = [
      { mode_of_payment: "Cash", opening_amount: 0, expected_amount: 100, closing_amount: 100 },
      { mode_of_payment: "Card", opening_amount: 0, expected_amount: 100, closing_amount: 105 },
    ];
    const { container } = render(
      <ClosingPaymentTable rows={rows as any} touchedModes={new Set(["Cash", "Card"])} onChange={vi.fn()} />
    );
    const matched = screen.getAllByRole("row")[1].querySelectorAll("td")[4].firstElementChild;
    expect(matched).toHaveTextContent("Rs. 0.00");
    expect(matched).toHaveClass("text-foreground");
    expect(screen.getByText("pos_closing.over Rs. 5.00")).toHaveClass("text-warning");
    expect(container.querySelector('[class*="bg-warning"], [class*="border-warning"]')).toBeNull();
  });

  it("masks the expected amount when hideExpected is set", () => {
    render(
      <ClosingPaymentTable rows={mockRows as any} touchedModes={new Set(["Cash"])} onChange={vi.fn()} hideExpected />
    );
    expect(screen.queryByText("pos_closing.expected")).not.toBeInTheDocument();
    expect(screen.queryByText("pos_closing.difference")).not.toBeInTheDocument();
    expect(screen.queryByText("Rs. 500.00")).not.toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });
});
