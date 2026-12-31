import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import POSOpeningProvider from "./POSOpeningProvider";
import ShiftLine from "./ShiftLine";

let mockPathname = "/register";

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useLocation: () => ({ pathname: mockPathname }),
  };
});

const { mockCheckPOSOpening, mockValidatePOSClose, mockGetChecklist, mockPosProfile, mockOpenShifts, mockBranches, mockSetBranch, mockUser } = vi.hoisted(() => ({
  mockOpenShifts: vi.fn(),
  mockBranches: vi.fn(),
  mockSetBranch: vi.fn(),
  mockUser: { name: "user1", roles: ["System Manager"] },
  mockCheckPOSOpening: vi.fn(),
  mockValidatePOSClose: vi.fn(),
  mockGetChecklist: vi.fn(),
  // Stable identity: a fresh object per render would re-trigger the
  // provider's posProfile effect on every state change and re-run
  // checkPOSStatus mid-assertion.
  mockPosProfile: { name: "POS-001", company: "Test", custom_daily_pos_close: 0 },
}));

vi.mock("../lib/pos-opening-api", () => ({
  checkPOSOpening: mockCheckPOSOpening,
  validatePOSClose: mockValidatePOSClose,
  parseFrappeError: (error: any) => {
    if (error?.httpStatus === 403) return "Permission denied";
    return null;
  },
  POSOpeningEntryRef: {},
}));

vi.mock("../lib/pos-closing-api", () => ({ getOpenPosOpeningEntries: mockOpenShifts }));
vi.mock("../lib/branch-api", () => ({ getWorkingBranches: mockBranches, setWorkingBranch: mockSetBranch }));

vi.mock("../lib/checklist-api", () => ({
  getChecklist: mockGetChecklist,
}));

vi.mock("./POSOpeningDialog", () => ({
  default: ({ state }: any) => <div data-testid="opening-dialog">{state}</div>,
}));

vi.mock("./POSOpeningScreen", () => ({
  default: ({ onSuccess }: any) => (
    <div data-testid="opening-screen">
      <button onClick={() => onSuccess()}>Open</button>
    </div>
  ),
}));

vi.mock("./ChecklistGateDialog", () => ({
  default: ({ onComplete }: any) => (
    <div data-testid="checklist-dialog">
      <button onClick={() => onComplete()}>Complete</button>
    </div>
  ),
}));

vi.mock("./POSClosingDialog", () => ({
  default: () => <div data-testid="closing-dialog">Closing</div>,
}));

vi.mock("../store/pos-store", () => ({
  usePOSStore: () => ({
    posProfile: mockPosProfile,
    showVoluntaryClosing: false,
    setShowVoluntaryClosing: vi.fn(),
  }),
}));

vi.mock("../store/root-store", () => ({
  useRootStore: () => ({
    user: mockUser,
  }),
}));

vi.mock("../i18n", () => ({
  t: (key: string, params?: Record<string, string>) => (params ? `${key} ${Object.values(params).join(" ")}` : key),
  getActiveDirection: () => "ltr",
  getActiveLanguage: () => "en",
}));

describe("POSOpeningProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = "/register";
    mockGetChecklist.mockResolvedValue({ logStatus: "Complete" });
    mockOpenShifts.mockResolvedValue([]);
    mockBranches.mockResolvedValue({ branches: ["Creek"], branch: "Creek", chosen: false });
    mockUser.roles = ["System Manager"];
  });

  it("renders loading state initially", () => {
    mockCheckPOSOpening.mockImplementation(() => new Promise(() => {}));

    render(
      <POSOpeningProvider>
        <div>Test Content</div>
      </POSOpeningProvider>
    );

    expect(screen.getByText(/common.checking_pos_status/i)).toBeInTheDocument();
  });

  it("renders children when no blocking state", async () => {
    mockCheckPOSOpening.mockResolvedValueOnce({
      message: [{ name: "OPEN-001", company: "Test", pos_profile: "POS-001", period_start_date: "2024-01-01" }],
    });
    mockValidatePOSClose.mockResolvedValueOnce({ message: "Success" });

    render(
      <POSOpeningProvider>
        <div>Test Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Test Content")).toBeInTheDocument();
    }, { timeout: 2000 });
  });

  it("shows opening screen when no existing entry", async () => {
    mockCheckPOSOpening.mockResolvedValueOnce({ message: 1 });
    mockValidatePOSClose.mockResolvedValueOnce({ message: "Success" });

    render(
      <POSOpeningProvider>
        <div>Test Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("opening-screen")).toBeInTheDocument();
    });
  });

  it("shows opening screen when check_opening_entry returns an empty list (ERPNext v16)", async () => {
    // v16's check_opening_entry returns [] where older versions returned 1;
    // both must land on the opening screen, not on a bare content render.
    mockCheckPOSOpening.mockResolvedValueOnce({ message: [] });
    mockValidatePOSClose.mockResolvedValueOnce({ message: "Success" });

    render(
      <POSOpeningProvider>
        <div>Test Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("opening-screen")).toBeInTheDocument();
    });
    expect(screen.queryByText("Test Content")).not.toBeInTheDocument();
  });

  it("gates the opening screen on a pending Opening checklist when check_opening_entry returns [] (ERPNext v16)", async () => {
    mockCheckPOSOpening.mockResolvedValue({ message: [] });
    mockValidatePOSClose.mockResolvedValue({ message: "Success" });
    mockGetChecklist
      .mockResolvedValueOnce({ logStatus: null })
      .mockResolvedValue({ logStatus: "Complete" });

    render(
      <POSOpeningProvider>
        <div>Test Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("checklist-dialog")).toBeInTheDocument();
    });

    fireEvent.click(await screen.findByRole("button", { name: "Complete" }));
    await waitFor(() => {
      expect(screen.getByTestId("opening-screen")).toBeInTheDocument();
    });
  });

  it("gates the opening screen on a pending Opening checklist (no entry yet)", async () => {
    mockCheckPOSOpening.mockResolvedValue({ message: 1 });
    mockValidatePOSClose.mockResolvedValue({ message: "Success" });
    // First poll: checklist pending (role-based Dependent Checklist goal
    // without a Quality Review). After completion: Complete.
    mockGetChecklist
      .mockResolvedValueOnce({ logStatus: null })
      .mockResolvedValue({ logStatus: "Complete" });

    render(
      <POSOpeningProvider>
        <div>Test Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("checklist-dialog")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("opening-screen")).not.toBeInTheDocument();

    // Completing the checklist re-runs the status check and lands on the
    // opening screen.
    fireEvent.click(await screen.findByRole("button", { name: "Complete" }));
    await waitFor(() => {
      expect(screen.getByTestId("opening-screen")).toBeInTheDocument();
    });
  });

  it("shows dialog when permission denied", async () => {
    mockCheckPOSOpening.mockRejectedValueOnce({ httpStatus: 403 });

    render(
      <POSOpeningProvider>
        <div>Test Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("opening-dialog")).toBeInTheDocument();
    });
  });

  it("handles cross-company open error", async () => {
    mockCheckPOSOpening.mockResolvedValueOnce({
      message: [{ name: "OPEN-001", company: "Other", pos_profile: "POS-001", period_start_date: "2024-01-01" }],
    });

    render(
      <POSOpeningProvider>
        <div>Test Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("opening-dialog")).toBeInTheDocument();
    });
  });

  it("does not show opening screen on /dashboard when no existing entry", async () => {
    mockPathname = "/dashboard";
    mockCheckPOSOpening.mockResolvedValueOnce({ message: 1 });
    mockValidatePOSClose.mockResolvedValueOnce({ message: "Success" });

    render(
      <POSOpeningProvider>
        <div>Dashboard Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Dashboard Content")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("opening-screen")).not.toBeInTheDocument();
  });

  it("does not show blocking dialog on /dashboard when daily close pending", async () => {
    mockPathname = "/dashboard";
    mockCheckPOSOpening.mockResolvedValueOnce({ message: 1 });
    mockValidatePOSClose.mockResolvedValueOnce({ message: "Failed" });
    mockPosProfile.custom_daily_pos_close = 1;

    render(
      <POSOpeningProvider>
        <div>Dashboard Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Dashboard Content")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("opening-dialog")).not.toBeInTheDocument();
    mockPosProfile.custom_daily_pos_close = 0;
  });

  it("shows opening screen when accessing /tables without existing entry", async () => {
    mockPathname = "/tables";
    mockCheckPOSOpening.mockResolvedValueOnce({ message: 1 });
    mockValidatePOSClose.mockResolvedValueOnce({ message: "Success" });

    render(
      <POSOpeningProvider>
        <div>Tables Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("opening-screen")).toBeInTheDocument();
    });
    expect(screen.queryByText("Tables Content")).not.toBeInTheDocument();
  });

  it("shows opening screen when accessing /orders without existing entry", async () => {
    mockPathname = "/orders";
    mockCheckPOSOpening.mockResolvedValueOnce({ message: 1 });
    mockValidatePOSClose.mockResolvedValueOnce({ message: "Success" });

    render(
      <POSOpeningProvider>
        <div>Orders Content</div>
      </POSOpeningProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("opening-screen")).toBeInTheDocument();
    });
    expect(screen.queryByText("Orders Content")).not.toBeInTheDocument();
  });
});

const show = () =>
  render(
    <POSOpeningProvider>
      <ShiftLine />
      <div>Test Content</div>
    </POSOpeningProvider>
  );
const asha = { name: "OPEN-A", user: "asha@x", full_name: "Asha", pos_profile: "POS-001", period_start_date: "2026-12-31 09:00:00" };
const nur = { ...asha, name: "OPEN-N", user: "nur@x", full_name: "Nur" };
const ownShift = (over = {}) => ({ name: "OPEN-1", company: "Test", pos_profile: "POS-001", period_start_date: "2026-12-31", ...over });

describe("a manager at the till", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = "/register";
    mockUser.roles = ["URY Manager"];
    mockValidatePOSClose.mockReset(); // answers the tests above did not use
    mockCheckPOSOpening.mockResolvedValue({ message: [] });
    mockValidatePOSClose.mockResolvedValue({ message: "Success" });
    mockGetChecklist.mockResolvedValue({ logStatus: "Pending" });
    mockBranches.mockResolvedValue({ branches: ["Creek"], branch: "Creek", chosen: false });
    mockOpenShifts.mockResolvedValue([asha]);
  });

  it("works on the open shift of the cashier, without a shift or checklist of their own", async () => {
    show();
    expect(await screen.findByText("Test Content")).toBeInTheDocument();
    expect(screen.getByTestId("shared-shift")).toHaveTextContent("shift.working_on_one Asha");
    expect(mockOpenShifts).toHaveBeenCalledWith("POS-001");
    expect(mockGetChecklist).not.toHaveBeenCalled();
  });

  it("names every open shift of several cashiers", async () => {
    mockOpenShifts.mockResolvedValue([asha, nur]);
    show();
    expect(await screen.findByTestId("shared-shift")).toHaveTextContent("shift.working_on_several Asha, Nur");
  });

  it("is not held up by an own shift on another register", async () => {
    mockCheckPOSOpening.mockResolvedValue({ message: [ownShift({ pos_profile: "POS-002" })] });
    show();
    expect(await screen.findByTestId("shared-shift")).toHaveTextContent("Asha");
  });

  it("opens their own shift when they are the main cashier of several", async () => {
    Object.assign(mockPosProfile, { multiple_cashier: 1, owner: "user1" });
    mockGetChecklist.mockResolvedValue({ logStatus: "Complete" });
    show();
    expect(await screen.findByTestId("opening-screen")).toBeInTheDocument();
    Object.assign(mockPosProfile, { multiple_cashier: 0, owner: "" });
  });

  it("uses their own shift when they have one here", async () => {
    mockGetChecklist.mockResolvedValue({ logStatus: "Complete" });
    mockCheckPOSOpening.mockResolvedValue({ message: [ownShift()] });
    show();
    expect(await screen.findByText("Test Content")).toBeInTheDocument();
    expect(screen.queryByTestId("shared-shift")).toBeNull();
    expect(mockOpenShifts).not.toHaveBeenCalled();
  });

  it("still has to close a shift left open overnight", async () => {
    mockPosProfile.custom_daily_pos_close = 1;
    mockValidatePOSClose.mockResolvedValue({ message: "Failed" });
    show();
    expect(await screen.findByTestId("opening-dialog")).toHaveTextContent("dailyClosePending");
    mockPosProfile.custom_daily_pos_close = 0;
  });

  it("changes nothing for a cashier or captain", async () => {
    mockUser.roles = ["URY Cashier", "URY Captain"];
    mockGetChecklist.mockResolvedValue({ logStatus: "Complete" });
    show();
    expect(await screen.findByTestId("opening-screen")).toBeInTheDocument();
    expect(mockOpenShifts).not.toHaveBeenCalled();
  });
});

describe("someone who works in two branches", () => {
  const two = (branch: string, chosen: boolean) => ({ branches: ["Creek", "Marina"], branch, chosen });
  const reload = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = "/register";
    mockUser.roles = ["URY Cashier"];
    mockCheckPOSOpening.mockResolvedValue({ message: [ownShift()] });
    mockBranches.mockResolvedValue(two("Creek", false));
    mockSetBranch.mockImplementation(async (branch: string) => two(branch, true));
    vi.stubGlobal("location", { ...window.location, reload });
    sessionStorage.setItem("kept", "1");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is asked once, before any shift is looked for", async () => {
    show();
    expect(await screen.findByRole("dialog", { name: "branch.choose_title" })).toBeInTheDocument();
    expect(mockCheckPOSOpening).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Creek" }));
    expect(await screen.findByText("Test Content")).toBeInTheDocument();
    expect(mockSetBranch).toHaveBeenCalledWith("Creek");
    expect(reload).not.toHaveBeenCalled();
  });

  it("starts again without the data of the first branch when choosing the other", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Marina" }));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem("kept")).toBeNull();
  });

  it("says so when the server refuses", async () => {
    mockSetBranch.mockRejectedValue(new Error("no"));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Marina" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("is not asked on the dashboard, nor after choosing", async () => {
    mockPathname = "/dashboard";
    const first = show();
    expect(await screen.findByText("Test Content")).toBeInTheDocument();
    first.unmount();
    mockPathname = "/register";
    mockBranches.mockResolvedValue(two("Marina", true));
    show();
    expect(await screen.findByText("Test Content")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is asked again when another window changed the branch, and keeps the page", async () => {
    mockBranches.mockResolvedValue(two("Creek", true));
    show();
    await screen.findByText("Test Content");
    mockBranches.mockResolvedValue(two("Marina", true));
    fireEvent.focus(window);
    expect(await screen.findByText("branch.moved_elsewhere")).toBeInTheDocument();
    expect(screen.getByText("Test Content")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Creek" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(reload).not.toHaveBeenCalled();
  });

  it("goes on when the branches cannot be read", async () => {
    mockBranches.mockRejectedValue(new Error("offline"));
    show();
    expect(await screen.findByText("Test Content")).toBeInTheDocument();
  });
});
