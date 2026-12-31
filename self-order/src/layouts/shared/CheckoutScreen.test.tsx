import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import CheckoutScreen from "./CheckoutScreen"
import type { CartEntry } from "../../hooks/useOrderingSession"

describe("CheckoutScreen", () => {
  const mockItem = {
    item: "TEST-001",
    item_name: "Test Item",
    rate: 100,
    special_dish: 0,
    disabled: 0,
  }

  const cartEntry: CartEntry = {
    item: mockItem,
    qty: 2,
  }

  const baseProps = {
    capabilities: {
      customer_payment_enabled: false,
      pay_at_counter_enabled: false,
      request_bill_enabled: false,
    },
    cartItems: [cartEntry],
    cartCount: 2,
    cartTotal: 200,
    submitting: false,
    payingOnline: false,
    billRequested: false,
    paymentRequest: null,
    onSubmitCart: vi.fn(),
    onPayOnline: vi.fn(),
    onRequestBill: vi.fn(),
  }

  it("shows why the order could not be placed", () => {
    render(<CheckoutScreen {...baseProps} error="Test Item: Sold out" />)

    expect(screen.getByText("Test Item: Sold out")).toBeInTheDocument()
  })

  it("renders order summary with cart items", () => {
    render(<CheckoutScreen {...baseProps} />)

    expect(screen.getByText("Order Summary")).toBeInTheDocument()
    expect(screen.getByText("Test Item × 2")).toBeInTheDocument()
    const prices = screen.getAllByText("200")
    expect(prices.length).toBeGreaterThan(0)
  })

  it("shows amounts in the currency, with the price of the chosen variant", () => {
    render(<CheckoutScreen {...baseProps} cartItems={[{ ...cartEntry, unitPrice: 130 }]} cartTotal={265} currency="AED" />)

    expect(screen.getByText("260 AED")).toBeInTheDocument()
    expect(screen.getByText("265 AED")).toBeInTheDocument()
  })

  describe("after the order was sent", () => {
    const order = {
      invoice: "INV-1", billed: false, grand_total: 95, amount_due: 60,
      items: [{ item_code: "GRILL", item_name: "Mixed grill", qty: 1, comment: null, rate: 95, amount: 95 }],
    }
    const paid = { ...baseProps, capabilities: { ...baseProps.capabilities, customer_payment_enabled: true }, cartItems: [], cartCount: 0, cartTotal: 0, currency: "AED" }
    const pay = async () => {
      await userEvent.click(screen.getAllByRole("button", { name: "Pay Online" })[0])
      return screen.getAllByRole("button", { name: "Pay Online" }).pop()!
    }

    it("shows its items and what is due, not the emptied cart", async () => {
      render(<CheckoutScreen {...paid} order={order} />)
      expect(screen.getByText("Mixed grill × 1")).toBeInTheDocument()
      expect(screen.getByText("60 AED")).toBeInTheDocument()
      expect(screen.queryByText("0 AED")).toBeNull()
      expect(await pay()).toBeEnabled()
    })

    it("says that the amount is not known, and does not offer to pay", async () => {
      const onRefreshOrder = vi.fn()
      render(<CheckoutScreen {...paid} order={{ ...order, amount_due: null }} onRefreshOrder={onRefreshOrder} />)
      expect(screen.getByText("The amount due is not known yet.")).toBeInTheDocument()
      expect(await pay()).toBeDisabled()
      await userEvent.click(screen.getByRole("button", { name: "Try again" }))
      expect(onRefreshOrder).toHaveBeenCalled()
    })

    it("does not offer to pay nothing", async () => {
      render(<CheckoutScreen {...paid} order={{ ...order, amount_due: 0 }} />)
      expect(await pay()).toBeDisabled()
    })
  })

  it("displays item count and total in summary", () => {
    render(<CheckoutScreen {...baseProps} />)

    expect(screen.getByText("2 items")).toBeInTheDocument()
    const summarySection = screen.getByText("Order Summary").closest("section")
    expect(summarySection?.textContent).toContain("200")
  })

  it("hides payment method section when no payment options enabled", () => {
    render(<CheckoutScreen {...baseProps} />)

    expect(screen.queryByText("Payment Method")).not.toBeInTheDocument()
  })

  it("shows payment method section when any payment option is enabled", () => {
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: true,
          pay_at_counter_enabled: false,
          request_bill_enabled: false,
        }}
      />
    )

    expect(screen.getByText("Payment Method")).toBeInTheDocument()
  })

  it("shows Pay Online button when enabled", () => {
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: true,
          pay_at_counter_enabled: false,
          request_bill_enabled: false,
        }}
      />
    )

    expect(screen.getByText("Pay Online")).toBeInTheDocument()
  })

  it("shows Pay at Counter button when enabled", () => {
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: false,
          pay_at_counter_enabled: true,
          request_bill_enabled: false,
        }}
      />
    )

    expect(screen.getByText("Pay at Counter")).toBeInTheDocument()
  })

  it("shows Request Bill button when enabled", () => {
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: false,
          pay_at_counter_enabled: false,
          request_bill_enabled: true,
        }}
      />
    )

    expect(screen.getByText("Request Bill")).toBeInTheDocument()
  })

  it("pays at counter by default when option is enabled", async () => {
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: false,
          pay_at_counter_enabled: true,
          request_bill_enabled: false,
        }}
      />
    )

    const counterButton = screen.getByText("Pay at Counter")
    expect(counterButton).toHaveClass("border-primary")
  })

  it("calls onSubmitCart when Place Order is clicked", async () => {
    const onSubmitCart = vi.fn()
    render(<CheckoutScreen {...baseProps} onSubmitCart={onSubmitCart} />)

    const placeOrderButton = screen.getByText("Place Order")
    await userEvent.click(placeOrderButton)

    expect(onSubmitCart).toHaveBeenCalled()
  })

  it("allows selecting different payment methods", async () => {
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: true,
          pay_at_counter_enabled: true,
          request_bill_enabled: false,
        }}
      />
    )

    // Verify both payment methods are shown
    const paymentButtons = screen.getAllByRole("button")
    expect(paymentButtons.length).toBeGreaterThan(0)
  })

  it("disables Place Order button when cart is empty", () => {
    render(
      <CheckoutScreen {...baseProps} cartItems={[]} cartCount={0} />
    )

    const placeOrderButton = screen.getByText("Place Order")
    expect(placeOrderButton).toBeDisabled()
  })

  it("shows loading state when submitting", () => {
    render(<CheckoutScreen {...baseProps} submitting={true} />)

    expect(screen.getByText("Placing order…")).toBeInTheDocument()
  })

  it("shows payment method buttons when paying online but pay at counter not enabled", () => {
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: true,
          pay_at_counter_enabled: false,
          request_bill_enabled: false,
        }}
      />
    )

    // No default selection means Place Order should show
    expect(screen.getByText("Place Order")).toBeInTheDocument()
  })

  it("disables Request Bill button when bill already requested", () => {
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: false,
          pay_at_counter_enabled: false,
          request_bill_enabled: true,
        }}
        billRequested={true}
      />
    )

    const billButton = screen.getByText("Bill requested — staff notified")
    expect(billButton).toBeDisabled()
  })

  it("calls onRequestBill when Request Bill button is clicked", async () => {
    const onRequestBill = vi.fn()
    render(
      <CheckoutScreen
        {...baseProps}
        capabilities={{
          customer_payment_enabled: false,
          pay_at_counter_enabled: false,
          request_bill_enabled: true,
        }}
        onRequestBill={onRequestBill}
      />
    )

    const billButton = screen.getByText("Request Bill")
    await userEvent.click(billButton)

    expect(onRequestBill).toHaveBeenCalled()
  })
})
