import { render } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";

const { getProductionUnitsForBranchMock, useKotErrorChannelsMock, showToastMock } = vi.hoisted(() => ({
  getProductionUnitsForBranchMock: vi.fn(),
  useKotErrorChannelsMock: vi.fn(),
  showToastMock: { error: vi.fn() },
}));

vi.mock("../lib/production-api", () => ({
  getProductionUnitsForBranch: (...args) => getProductionUnitsForBranchMock(...args),
}));

vi.mock("../lib/realtime", () => ({
  useKotErrorChannels: (...args) => useKotErrorChannelsMock(...args),
}));

vi.mock("@ury/core", () => ({ subscribeKotPrintFailed: () => () => {} }));

vi.mock("@ury/ui", () => ({ showToast: showToastMock }));

vi.mock("../store/pos-store", () => ({
  usePOSStore: () => ({ posProfile: { name: "Front Till", branch: "Kozhikode" } }),
}));

import KotAlertListener from "./KotAlertListener";
import { useTillAlerts } from "../store/till-alerts";
import { initI18n } from "../i18n";

/** The handler the listener gave to the channels. */
async function listening() {
  getProductionUnitsForBranchMock.mockResolvedValueOnce(["Square Central Kitchen"]);
  render(<KotAlertListener />);
  await new Promise(r => setTimeout(r, 0));
  return useKotErrorChannelsMock.mock.calls[0][2];
}

const late = {
  kot: "KOT-7", invoice: "INV-12", production: "Square Central Kitchen",
  pos_profile: "Front Till", restaurant_table: "T4",
};
const bell = () => useTillAlerts.getState().alerts.map((a) => a.message);

describe("KotAlertListener", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await initI18n("en");
    useTillAlerts.getState().reset();
  });

  it("is a headless component", () => {
    getProductionUnitsForBranchMock.mockResolvedValueOnce(["unit-1"]);
    const { container } = render(<KotAlertListener />);
    expect(container.firstChild).toBeNull();
  });

  it("loads production units on mount", async () => {
    getProductionUnitsForBranchMock.mockResolvedValueOnce(["unit-1", "unit-2"]);
    render(<KotAlertListener />);
    await new Promise(r => setTimeout(r, 100));
    expect(getProductionUnitsForBranchMock).toHaveBeenCalledTimes(1);
  });

  it("calls useKotErrorChannels hook", async () => {
    getProductionUnitsForBranchMock.mockResolvedValueOnce(["unit-1"]);
    render(<KotAlertListener />);
    await new Promise(r => setTimeout(r, 100));
    expect(useKotErrorChannelsMock).toHaveBeenCalled();
  });

  it("shows error toast when error occurs", async () => {
    getProductionUnitsForBranchMock.mockResolvedValueOnce(["unit-1"]);
    render(<KotAlertListener />);
    await new Promise(r => setTimeout(r, 100));
    const handler = useKotErrorChannelsMock.mock.calls[0]?.[2];
    handler?.({ message: "Test error" });
    expect(showToastMock.error).toHaveBeenCalledWith("Test error");
  });

  it("handles empty production units", async () => {
    getProductionUnitsForBranchMock.mockResolvedValueOnce([]);
    render(<KotAlertListener />);
    await new Promise(r => setTimeout(r, 100));
    expect(useKotErrorChannelsMock).toHaveBeenCalledWith("Kozhikode", [], expect.any(Function));
  });

  it("handles API errors", async () => {
    getProductionUnitsForBranchMock.mockRejectedValueOnce(new Error("API failed"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<KotAlertListener />);
    await new Promise(r => setTimeout(r, 100));
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("says which order was late and what to do, in toast and bell", async () => {
    const handler = await listening();
    handler(late);
    const said = "The kitchen had no ticket for table T4 (Square Central Kitchen). One was made just now. Check with the kitchen that they have it.";
    expect(showToastMock.error).toHaveBeenCalledWith(said);
    expect(bell()).toEqual([said]);
  });

  it("joins the Arabic preposition to the table and to the bill", async () => {
    await initI18n("ar");
    const handler = await listening();
    handler(late);
    handler({ ...late, kot: "KOT-8", restaurant_table: null });
    handler({ invoice: "INV-13", production: "المطبخ", failed: 1 });
    expect(bell()).toEqual([
      "تعذر إنشاء تذكرة مطبخ للفاتورة INV-13 (المطبخ). أبلغ المطبخ بالطلب بنفسك، ثم اطلب من أحد المديرين التحقق.",
      "لم تكن لدى المطبخ تذكرة للفاتورة INV-12 (Square Central Kitchen). أُنشئت تذكرة الآن. تأكد من المطبخ أنها وصلتهم.",
      "لم تكن لدى المطبخ تذكرة للطاولة T4 (Square Central Kitchen). أُنشئت تذكرة الآن. تأكد من المطبخ أنها وصلتهم.",
    ]);
  });

  it("says to tell the kitchen when no ticket could be made", async () => {
    const handler = await listening();
    handler({ invoice: "INV-12", production: "المطبخ", pos_profile: "Front Till", failed: 1 });
    expect(bell()).toEqual([
      "No kitchen ticket could be made for bill INV-12 (المطبخ). Tell the kitchen the order yourself, then ask a manager to check.",
    ]);
  });

  it("warns once when the same news comes again, also after the bell is cleared", async () => {
    const handler = await listening();
    handler(late);
    handler(late);
    useTillAlerts.getState().clear();
    handler(late);
    expect(showToastMock.error).toHaveBeenCalledTimes(1);
    expect(bell()).toEqual([]);
  });

  it("leaves another till's ticket to that till", async () => {
    const handler = await listening();
    handler({ ...late, pos_profile: "Bar Till" });
    expect(showToastMock.error).not.toHaveBeenCalled();
    expect(bell()).toEqual([]);
  });
});
