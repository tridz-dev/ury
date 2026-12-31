import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { useTillAlerts } from "../store/till-alerts";
import userEvent from "@testing-library/user-event";
import Header from "./Header";
import { TillContext } from "./till-context";
import { logout } from "@ury/core";
import { BrowserRouter } from "react-router-dom";

const mockPath = vi.hoisted(() => ({ current: "/register" }));

const { mockIsPrintStatusDisabled } = vi.hoisted(() => ({
  mockIsPrintStatusDisabled: vi.fn(),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useLocation: () => ({ pathname: mockPath.current }),
    useNavigate: () => vi.fn(),
  };
});

vi.mock("@ury/core", () => ({
  logout: vi.fn().mockResolvedValue(undefined),
  withReturnContext: (path: string) => path,
  formatCurrency: (amount: number) => `Rs. ${amount}`,
  isPrintStatusDisabled: mockIsPrintStatusDisabled,
  DESK_RETURN_STORAGE_KEY: "ury:desk_return_to",
  parseFrappeError: (_error: unknown, fallback: string) => fallback,
}));

vi.mock("./PrinterWatch", () => ({
  PrinterStatusButton: () => (
    <button type="button" data-testid="printer-status-button">
      Printer Status
    </button>
  ),
}));

const mockUser = vi.hoisted(() => ({ roles: [] as string[] }));

vi.mock("../store/root-store", () => ({
  useRootStore: (selector: any) => {
    const state = {
      user: {
        name: "test_user",
        full_name: "Test User",
        roles: mockUser.roles,
      },
      orderSearchQuery: "",
      setOrderSearchQuery: vi.fn(),
    };
    return typeof selector === "function" ? selector(state) : state;
  },
}));

const send = vi.hoisted(() => ({ pendingSend: null as object | null, setPendingSend: vi.fn() }));
vi.mock("../store/pos-store", () => ({
  usePOSStore: () => ({
    searchQuery: "",
    setSearchQuery: vi.fn(),
    setShowVoluntaryClosing: vi.fn(),
    ...send,
  }),
}));

vi.mock("@ury/ui", async () => {
  const actual = await vi.importActual("@ury/ui");
  return {
    ...actual,
    showToast: {
      error: vi.fn(),
    },
  };
});

vi.mock("../i18n", () => ({
  t: (key: string) => key,
  tUser: (name: string | null | undefined) => name ?? "",
  getActiveLanguage: () => "en",
}));

describe("Header", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    mockIsPrintStatusDisabled.mockReturnValue(false);
  });

  it("renders the header", () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    expect(screen.getByAltText("URY POS")).toBeInTheDocument();
  });

  it("renders the search bar with appropriate placeholder", () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    const searchInput = screen.getByPlaceholderText("header.search_placeholder_menu");
    expect(searchInput).toBeInTheDocument();
  });

  it("has no search on the payment page", () => {
    mockPath.current = "/orders/INV-1/pay";
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );
    mockPath.current = "/register";

    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("opens user menu when user button is clicked", async () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    const userButton = screen.getByRole("button", { name: /Test User/i });
    await userEvent.click(userButton);

    expect(screen.getByText("header.close_shift")).toBeInTheDocument();
  });

  it("displays user menu options when menu is open", async () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    const userButton = screen.getByRole("button", { name: /Test User/i });
    await userEvent.click(userButton);

    expect(screen.getByText("header.logout")).toBeInTheDocument();
    expect(screen.getByText("header.clear_cache")).toBeInTheDocument();
    expect(screen.getByText("header.switch_to_desk")).toBeInTheDocument();
  });

  it("navigates to /desk/ury when switch to desk is clicked", async () => {
    const originalLocation = window.location;
    delete (window as any).location;
    window.location = { ...originalLocation, href: "" } as any;

    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    const userButton = screen.getByRole("button", { name: /Test User/i });
    await userEvent.click(userButton);

    const switchBtn = screen.getByText("header.switch_to_desk");
    await userEvent.click(switchBtn);

    expect(window.location.href).toContain("/desk/ury");

    window.location = originalLocation as any;
  });

  it.each([
    [["URY Cashier"], "/desk/pos-operations"],
    [["URY Cashier", "URY Manager"], "/desk/ury"],
    [["URY Cashier", "URY Admin"], "/desk/ury"],
    [["URY Cashier", "System Manager"], "/desk/ury"],
  ])("switch to desk for roles %j goes to %s", async (roles, expected) => {
    mockUser.roles = roles;
    const originalLocation = window.location;
    delete (window as any).location;
    window.location = { ...originalLocation, href: "" } as any;

    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );
    await userEvent.click(screen.getByRole("button", { name: /Test User/i }));
    await userEvent.click(screen.getByText("header.switch_to_desk"));

    expect(window.location.href).toContain(expected);
    expect(window.location.href).not.toContain("/pos/dashboard");

    window.location = originalLocation as any;
    mockUser.roles = [];
  });

  it("renders logo link to /desk", () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    const logoLink = screen.getByAltText("URY POS").closest("a");
    expect(logoLink).toHaveAttribute("href", "/desk");
  });

  it("stores return context in sessionStorage when logo link is clicked", async () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    const logoLink = screen.getByAltText("URY POS").closest("a");
    expect(logoLink).not.toBeNull();
    logoLink?.addEventListener("click", (e) => e.preventDefault());
    await userEvent.click(logoLink!);

    const stored = sessionStorage.getItem("ury:desk_return_to");
    expect(stored).not.toBeNull();
    const parsed = JSON.parse(stored!);
    expect(parsed.label).toBe("POS");
  });

  it("renders the printer status button next to the user menu when enabled", () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    const printerButton = screen.getByTestId("printer-status-button");
    expect(printerButton).toBeInTheDocument();

    const userButton = screen.getByRole("button", { name: /Test User/i });
    // The printer button must sit immediately before the user menu in the
    // right-side actions group.
    expect(
      printerButton.compareDocumentPosition(userButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("hides the printer status button when print status is disabled", () => {
    mockIsPrintStatusDisabled.mockReturnValue(true);

    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    expect(screen.queryByTestId("printer-status-button")).not.toBeInTheDocument();
  });

  it("renders only one user menu and one printer button", () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );

    expect(screen.getAllByRole("button", { name: /Test User/i })).toHaveLength(1);
    expect(screen.getAllByTestId("printer-status-button")).toHaveLength(1);
  });

  describe("signing out", () => {
    const originalLocation = window.location;
    beforeEach(() => {
      delete (window as any).location;
      window.location = { ...originalLocation, href: "" } as any;
    });
    afterEach(() => {
      window.location = originalLocation as any;
      send.pendingSend = null;
    });
    const signOut = async () => {
      render(<Header />, { wrapper: BrowserRouter });
      await userEvent.click(screen.getByRole("button", { name: /Test User/i }));
      await userEvent.click(screen.getByText("header.logout"));
    };

    it("asks nothing when every order is settled", async () => {
      await signOut();
      expect(logout).toHaveBeenCalled();
      expect(window.location.href).toContain("/login");
    });

    it("warns about an unconfirmed order, and removes it only when the user signs out", async () => {
      send.pendingSend = { unclear: true };
      await signOut();
      expect(screen.getByText("unconfirmed_send.sign_out_unclear")).toBeInTheDocument();
      expect(logout).not.toHaveBeenCalled();
      const look = (key: string) => screen.getByText(key).className;
      expect(look("unconfirmed_send.stay")).toContain("bg-action");
      expect(look("unconfirmed_send.sign_out")).not.toContain("bg-action");
      await userEvent.click(screen.getByText("unconfirmed_send.stay"));
      expect(send.setPendingSend).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole("button", { name: /Test User/i }));
      await userEvent.click(screen.getByText("header.logout"));
      await userEvent.click(screen.getByText("unconfirmed_send.sign_out"));
      expect(logout).toHaveBeenCalledTimes(1);
      expect(send.setPendingSend).toHaveBeenCalledWith(null);
      expect(window.location.href).toContain("/login");
    });

    it("keeps the order when signing out fails", async () => {
      send.pendingSend = { unclear: true, refused: true };
      vi.mocked(logout).mockRejectedValueOnce(new Error("offline"));
      await signOut();
      expect(screen.getByText("unconfirmed_send.sign_out_refused")).toBeInTheDocument();
      await userEvent.click(screen.getByText("unconfirmed_send.sign_out"));
      expect(send.setPendingSend).not.toHaveBeenCalled();
    });
  });

  it("says that clearing the cache removes an unconfirmed order", async () => {
    send.pendingSend = { unclear: true };
    render(<Header />, { wrapper: BrowserRouter });
    await userEvent.click(screen.getByRole("button", { name: /Test User/i }));
    await userEvent.click(screen.getByText("header.clear_cache"));
    expect(screen.getByText("unconfirmed_send.clear_cache")).toBeInTheDocument();
    send.pendingSend = null;
  });

  it("asks before clearing the cache", async () => {
    render(
      <BrowserRouter>
        <Header />
      </BrowserRouter>
    );
    localStorage.setItem("keep", "1");

    await userEvent.click(screen.getByRole("button", { name: /Test User/i }));
    await userEvent.click(screen.getByText("header.clear_cache"));
    expect(screen.getByText("header.clear_cache_title")).toBeInTheDocument();
    expect(localStorage.getItem("keep")).toBe("1");

    await userEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(screen.queryByText("header.clear_cache_title")).not.toBeInTheDocument();
    expect(localStorage.getItem("keep")).toBe("1");
  });
});

describe("Header, who and what", () => {
  beforeEach(() => {
    mockPath.current = "/register";
    useTillAlerts.getState().clear();
  });
  afterEach(() => {
    mockUser.roles = [];
    useTillAlerts.getState().clear();
  });
  const show = () => render(<Header />, { wrapper: BrowserRouter });

  it("says the highest restaurant role under the name", () => {
    mockUser.roles = ["URY Cashier", "URY Manager"];
    show();
    expect(screen.getByText("roles.manager")).toBeInTheDocument();
    expect(screen.queryByText("roles.cashier")).not.toBeInTheDocument();
  });

  it("has no bell until the till has warned about something, then lists and clears it", async () => {
    show();
    expect(screen.queryByRole("button", { name: "alerts.title_count" })).toBeNull();
    act(() => useTillAlerts.getState().add("Grill did not get the ticket"));
    expect(screen.getByRole("status")).toHaveTextContent("Grill did not get the ticket");
    const bell = screen.getByRole("button", { name: "alerts.title_count" });
    await userEvent.click(bell);
    expect(screen.getByRole("dialog")).toHaveTextContent("Grill did not get the ticket");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bell).toHaveFocus();
    await userEvent.click(bell);
    await userEvent.click(screen.getByRole("button", { name: "alerts.clear" }));
    expect(screen.queryByRole("button", { name: "alerts.title_count" })).toBeNull();
  });
});

describe("Header, branch", () => {
  const changeBranch = vi.fn(async () => {});
  const show = (branches: string[]) =>
    render(
      <TillContext.Provider value={{ sharedShifts: [], branches, branch: "Creek", changeBranch }}>
        <BrowserRouter>
          <Header />
        </BrowserRouter>
      </TillContext.Provider>
    );
  const openMenu = () => userEvent.click(screen.getByRole("button", { name: /Test User/ }));
  const entry = () => screen.queryByRole("button", { name: "branch.current" });

  beforeEach(() => {
    changeBranch.mockClear();
    mockPath.current = "/register";
    send.pendingSend = null;
  });
  afterEach(() => {
    mockPath.current = "/register";
    send.pendingSend = null;
  });

  it("offers the other branches in the user menu", async () => {
    show(["Creek", "Marina"]);
    await openMenu();
    await userEvent.click(entry()!);
    expect(screen.getByRole("button", { name: "Creek" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Marina" }));
    expect(changeBranch).toHaveBeenCalledWith("Marina");
  });

  it("has nothing to offer with one branch, or while taking a payment", async () => {
    const one = show(["Creek"]);
    await openMenu();
    expect(entry()).toBeNull();
    one.unmount();
    mockPath.current = "/orders/INV-1/pay";
    show(["Creek", "Marina"]);
    await openMenu();
    expect(entry()).toBeNull();
  });

  it("keeps the branch while an order is not finished", async () => {
    send.pendingSend = {};
    show(["Creek", "Marina"]);
    await openMenu();
    await userEvent.click(entry()!);
    expect(screen.getByText("branch.order_open")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marina" })).toBeDisabled();
  });
});
