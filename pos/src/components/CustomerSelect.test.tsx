import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerSelect } from "./CustomerSelect";
import { forgetMembers } from "../lib/member-check";
import { posLoyaltyApi } from "../lib/pos-loyalty-api";

vi.mock("../store/pos-store", () => ({
  usePOSStore: () => storeState,
}));

vi.mock("./AggregatorSelect", () => ({
  AggregatorSelect: () => <div data-testid="aggregator">Aggregator</div>,
}));

const pickerProps = vi.fn();
const storeState = {
  selectedCustomer: null as null | { id: string; name: string; phone: string },
  setSelectedCustomer: vi.fn(),
  selectedOrderType: "Regular",
  isUpdatingOrder: false,
};
vi.mock("./CustomerPicker", () => ({
  CustomerPicker: (props: Record<string, unknown>) => {
    pickerProps(props);
    return <div data-testid="picker">Picker</div>;
  },
}));

describe("CustomerSelect", () => {
  it("renders without crashing", () => {
    const { container } = render(<CustomerSelect />);
    expect(container).toBeTruthy();
  });

  it("renders picker component by default", () => {
    const { getByTestId } = render(<CustomerSelect />);
    expect(getByTestId("picker")).toBeInTheDocument();
  });

  it("does not pass an orderType filter to the picker (picker always searches all customers)", () => {
    pickerProps.mockClear();
    render(<CustomerSelect />);
    expect(pickerProps).toHaveBeenCalled();
    expect(pickerProps.mock.calls[0][0]).not.toHaveProperty("orderType");
  });

  it("keeps the picker enabled while an order is being updated (customer can change on an open order)", () => {
    storeState.isUpdatingOrder = true;
    pickerProps.mockClear();
    render(<CustomerSelect />);
    expect(pickerProps.mock.calls[0][0].disabled).toBeFalsy();
    storeState.isUpdatingOrder = false;
  });

  it("still disables the picker when the parent disables it", () => {
    pickerProps.mockClear();
    render(<CustomerSelect disabled />);
    expect(pickerProps.mock.calls[0][0].disabled).toBe(true);
  });

  it("accepts disabled prop", () => {
    const { container } = render(<CustomerSelect disabled={true} />);
    expect(container).toBeTruthy();
  });

  it("handles missing store gracefully", () => {
    const { container } = render(<CustomerSelect />);
    expect(container.firstChild).toBeTruthy();
  });

  describe("member mark", () => {
    const pick = (phone: string, id = "C-1") =>
      Object.assign(storeState, { selectedCustomer: { id, name: "Sample Guest", phone }, posProfile: { default_customer: { customer: "Walk-in" } } });
    const boot = (cfg?: object) => {
      (window as unknown as { frappe?: object }).frappe = cfg && { boot: { ury_pos_loyalty: cfg } };
    };
    const lookup = vi.spyOn(posLoyaltyApi, "lookup");

    beforeEach(() => {
      forgetMembers();
      lookup.mockReset().mockResolvedValue({ found: true, name: "Sample Guest", has_points: true });
      boot({});
    });
    afterEach(() => {
      boot();
      storeState.selectedCustomer = null;
    });

    it("shows a member after one request, however often it draws", async () => {
      pick("0500000000");
      const view = render(<CustomerSelect />);
      expect(await view.findByTestId("member-mark")).toHaveTextContent("Member");
      view.rerender(<CustomerSelect />);
      view.unmount();
      expect(await render(<CustomerSelect />).findByTestId("member-mark")).toBeInTheDocument();
      expect(lookup).toHaveBeenCalledTimes(1);
    });

    it("marks the member's own customer record only (R22-2)", async () => {
      lookup.mockResolvedValue({ found: true, name: "Sample Guest", customer: "C-1" });
      pick("0500000000");
      const own = render(<CustomerSelect />);
      expect(await own.findByTestId("member-mark")).toBeInTheDocument();
      own.unmount();
      pick("0500000000", "C-2");
      const other = render(<CustomerSelect />);
      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
      expect(other.queryByTestId("member-mark")).toBeNull();
    });

    it("asks nothing with loyalty off, for a captain, without a phone or for the default customer", () => {
      pick("0500000000");
      boot();
      render(<CustomerSelect />);
      boot({ lookup_only: true });
      render(<CustomerSelect />);
      boot({});
      pick("");
      render(<CustomerSelect />);
      pick("0500000000", "Walk-in");
      render(<CustomerSelect />);
      expect(lookup).not.toHaveBeenCalled();
    });

    it("stops after 15 numbers in a minute, so that a cashier can still look one up", async () => {
      for (let i = 0; i < 20; i++) {
        pick(`05000001${10 + i}`);
        render(<CustomerSelect />).unmount();
      }
      expect(lookup).toHaveBeenCalledTimes(15);
    });
  });
});
