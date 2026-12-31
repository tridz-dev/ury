import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import OpenEntries from "./OpenEntries";

// Mock the API
const getOpenPosOpeningEntriesMock = vi.fn();
vi.mock("../lib/pos-closing-api", () => ({
  getOpenPosOpeningEntries: (...args: any[]) => getOpenPosOpeningEntriesMock(...args),
}));

// Mock the store
const mockPosStore = {
  posProfile: { name: "POS-001", branch: "Kozhikode" },
  setShowVoluntaryClosing: vi.fn(),
};
const mockUser = { name: "user1@example.com", roles: ["URY Cashier"] };
vi.mock("../store/root-store", () => ({
  useRootStore: () => ({ user: mockUser }),
}));
vi.mock("../components/POSClosingDialog", () => ({
  default: ({ openingEntryName }: any) => <div>closing {openingEntryName}</div>,
}));
vi.mock("../store/pos-store", () => ({
  usePOSStore: () => mockPosStore,
}));

// Mock i18n
vi.mock("../i18n", () => ({
  getActiveLanguage: () => "en",
  getActiveDirection: () => "ltr",
  t: (key: string, params?: Record<string, string>) =>
    params ? `${key} ${Object.values(params).join(" ")}` : key,
}));

// Mock UI components
vi.mock("@ury/ui", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Button: ({ children, onClick }: any) => <button onClick={onClick}>{children}</button>,
  Card: ({ children }: any) => <div data-testid="card">{children}</div>,
  CardContent: ({ children }: any) => <div data-testid="card-content">{children}</div>,
  Spinner: ({ size }: any) => <div data-testid="spinner">{size}</div>,
}));

describe("OpenEntries", () => {
  beforeEach(() => {
    getOpenPosOpeningEntriesMock.mockReset();
  });

  it("renders the page title", async () => {
    getOpenPosOpeningEntriesMock.mockResolvedValueOnce([]);

    render(<OpenEntries />);

    await waitFor(() => {
      expect(screen.getByText("Open Sessions")).toBeInTheDocument();
    });
  });

  it("shows loading spinner while fetching data", () => {
    getOpenPosOpeningEntriesMock.mockImplementationOnce(
      () => new Promise(() => {}) // Never resolves
    );

    render(<OpenEntries />);

    expect(screen.getByTestId("spinner")).toBeInTheDocument();
  });

  it("shows error message when API fails", async () => {
    getOpenPosOpeningEntriesMock.mockRejectedValueOnce(
      new Error("API Error")
    );

    render(<OpenEntries />);

    await waitFor(() => {
      expect(screen.getByText("Failed to load open sessions")).toBeInTheDocument();
    });
  });

  it("shows empty state when no entries are returned", async () => {
    getOpenPosOpeningEntriesMock.mockResolvedValueOnce([]);

    render(<OpenEntries />);

    await waitFor(() => {
      expect(screen.getByText("No open POS sessions")).toBeInTheDocument();
    });
  });

  it("displays a table with entries when data is available", async () => {
    const mockEntries = [
      {
        name: "entry-1",
        user: "user1@example.com",
        period_start_date: "2024-01-15T10:30:00",
        pos_profile: "POS-001",
      },
      {
        name: "entry-2",
        user: "user2@example.com",
        period_start_date: "2024-01-15T14:45:00",
        pos_profile: "POS-002",
      },
    ];

    getOpenPosOpeningEntriesMock.mockResolvedValueOnce(mockEntries);

    render(<OpenEntries />);

    await waitFor(() => {
      expect(screen.getByText("user1@example.com")).toBeInTheDocument();
      expect(screen.getByText("user2@example.com")).toBeInTheDocument();
      expect(screen.getByText("POS-001")).toBeInTheDocument();
      expect(screen.getByText("POS-002")).toBeInTheDocument();
    });
  });

  it("formats dates correctly in the table", async () => {
    const mockEntries = [
      {
        name: "entry-1",
        user: "testuser",
        period_start_date: "2024-01-15T10:30:00",
        pos_profile: "POS-001",
      },
    ];

    getOpenPosOpeningEntriesMock.mockResolvedValueOnce(mockEntries);

    render(<OpenEntries />);

    await waitFor(() => {
      // The date should be formatted as "Jan 15, 10:30 AM": no year, in the screen's language.
      const dateText = screen.getByText(/Jan 15, 10:30 AM/);
      expect(dateText).toBeInTheDocument();
    });
  });

  it("handles no posProfile gracefully", async () => {
    mockPosStore.posProfile = null;
    getOpenPosOpeningEntriesMock.mockResolvedValueOnce([]);

    render(<OpenEntries />);

    await waitFor(() => {
      expect(screen.getByText("Open Sessions")).toBeInTheDocument();
      // Should not call the API
      expect(getOpenPosOpeningEntriesMock).not.toHaveBeenCalled();
    });

    // Reset for other tests
    mockPosStore.posProfile = { name: "POS-001", branch: "Kozhikode" };
  });

  beforeEach(() => {
    mockPosStore.posProfile = { name: "POS-001", branch: "Kozhikode" };
  });

  const twoShifts = [
    { name: "entry-1", user: "user1@example.com", period_start_date: "2024-01-15T10:30:00", pos_profile: "POS-001" },
    { name: "entry-2", user: "user2@example.com", period_start_date: "2024-01-15T14:45:00", pos_profile: "POS-001" },
  ];

  it("lets a cashier close only their own shift, through the shift gate", async () => {
    getOpenPosOpeningEntriesMock.mockResolvedValueOnce(twoShifts);
    render(<OpenEntries />);

    const buttons = await screen.findAllByRole("button", { name: "header.close_shift" });
    expect(buttons).toHaveLength(1);
    buttons[0].click();
    expect(mockPosStore.setShowVoluntaryClosing).toHaveBeenCalledWith(true);
  });

  it("lets a manager close another cashier's shift", async () => {
    mockUser.roles = ["URY Manager"];
    getOpenPosOpeningEntriesMock.mockResolvedValueOnce(twoShifts);
    render(<OpenEntries />);

    const buttons = await screen.findAllByRole("button", { name: "header.close_shift" });
    buttons[1].click();
    expect(await screen.findByText("closing entry-2")).toBeInTheDocument();
    mockUser.roles = ["URY Cashier"];
  });

  it("retries a failed load", async () => {
    getOpenPosOpeningEntriesMock.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(twoShifts);
    render(<OpenEntries />);

    (await screen.findByRole("button", { name: /common.retry/ })).click();
    expect(await screen.findByText("user2@example.com")).toBeInTheDocument();
  });

  it("names the signed-in person and says how long the shift has been open", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2024-01-15T16:45:00") });
    try {
      getOpenPosOpeningEntriesMock.mockResolvedValueOnce(twoShifts);
      (mockUser as any).full_name = "Asha Nair";
      render(<OpenEntries />);

      expect(await screen.findByText("Asha Nair")).toBeInTheDocument();
      expect(screen.queryByText("user1@example.com")).not.toBeInTheDocument();
      expect(screen.getByText("open_entries.since_for 10:30 AM open_entries.hours 6")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      delete (mockUser as any).full_name;
    }
  });
});
