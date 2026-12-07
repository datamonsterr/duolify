import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { authRequest } from "../accounts/session";
import { HeaderStats, SupportRail } from "./SupportRail";

vi.mock("../accounts/session", () => {
  const authRequest = vi.fn();
  return {
    authRequest,
    session: {
      request: (path: string, method = "GET", body?: unknown) =>
        authRequest(path, body, "test-access-token", method),
    },
  };
});
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    onClick,
    ...rest
  }: {
    children: ReactNode;
    to: string;
    onClick?: () => void;
  }) => (
    <a href={to} onClick={onClick} {...rest}>
      {children}
    </a>
  ),
}));

const wallet = {
  available: 1240,
  purchased: 500,
  subscription: 0,
  reserved: 0,
  daily_free: {
    available: 740,
    granted: 1000,
    resets_at: "2026-11-24T00:00:00Z",
    timezone: "UTC",
  },
  recent_activity: [],
};
const answers = {
  "/v1/me/credits": wallet,
  "/v1/gamification/streak": {
    current_days: 4,
    today_done: true,
    freezes: { held: 1, cap: 2 },
  },
  "/v1/gamification": { daily_xp: 23, daily_goal: 46 },
  "/v1/gamification/league": {
    state: "active",
    league: { name: "Dawn", tier: 1 },
    self: { rank: 3, weekly_xp: 15, zone: "promotion" },
  },
};
function answer(
  pairs: Record<string, unknown>,
): (path: string) => Promise<unknown> {
  return (path) =>
    pairs[path] === undefined
      ? Promise.reject(new Error("offline"))
      : Promise.resolve(pairs[path]);
}

describe("support rail and header stats", () => {
  beforeEach(() => {
    vi.mocked(authRequest).mockReset();
  });

  it("rail cards read the same values as the header stats and each links to its route", async () => {
    vi.mocked(authRequest).mockImplementation(answer(answers));
    const header = render(<HeaderStats revision="/" />);
    const streak = await screen.findByRole("link", { name: "4 day streak" });
    expect(streak).toHaveAttribute("href", "/streak");
    expect(streak).toHaveTextContent("4");
    const goal = await screen.findByRole("link", { name: "23 of 46 XP today" });
    expect(goal).toHaveAttribute("href", "/streak");
    expect(goal).toHaveTextContent("23 / 46");
    const credits = await screen.findByRole("link", { name: "1,240 credits" });
    expect(credits).toHaveAttribute("href", "/credits");
    header.unmount();

    render(<SupportRail revision="/" />);
    const rail = screen.getByRole("complementary", { name: "Your progress" });
    expect(
      await within(rail).findByRole("link", { name: /Daily goal/ }),
    ).toHaveAttribute("href", "/streak");
    expect(
      within(rail).getByRole("link", { name: /Daily goal/ }),
    ).toHaveTextContent("23 / 46");
    expect(
      within(rail).getByRole("link", { name: /Streak freezes/ }),
    ).toHaveTextContent("1 of 2");
    const league = within(rail).getByRole("link", { name: /League/ });
    expect(league).toHaveAttribute("href", "/leagues");
    expect(league).toHaveTextContent("Dawn, rank 3");
    expect(within(rail).getByRole("link", { name: /Credits/ })).toHaveAttribute(
      "href",
      "/credits",
    );
    expect(
      within(rail).getByRole("link", { name: "4 day streak" }),
    ).toBeVisible();
  });

  it("shows the credit balance once in the rail", async () => {
    vi.mocked(authRequest).mockImplementation(answer(answers));
    const { container } = render(<SupportRail revision="/" />);
    await screen.findByRole("link", { name: "1,240 credits" });
    await screen.findByText(/Dawn, rank 3/);
    expect(container.textContent?.match(/1,240/g)).toHaveLength(1);
  });

  it("keeps the last values and says when they are from, once reads go offline", async () => {
    vi.mocked(authRequest).mockImplementation(answer(answers));
    const { rerender } = render(<SupportRail revision="/courses" />);
    await screen.findByRole("link", { name: "1,240 credits" });
    await screen.findByText(/Dawn, rank 3/);
    expect(screen.queryByText(/as of/i)).toBeNull();
    vi.mocked(authRequest).mockRejectedValue(new Error("offline"));
    rerender(<SupportRail revision="/credits" />);
    expect(
      await screen.findByText(/Offline, showing values as of/),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "1,240 credits" })).toBeVisible();
  });

  it("shows dashes, not sentences, while nothing has loaded", async () => {
    vi.mocked(authRequest).mockRejectedValue(new Error("offline"));
    render(<HeaderStats revision="/" />);
    await waitFor(() => expect(authRequest).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(3);
    for (const link of links) expect(link).toHaveTextContent("–");
    expect(screen.queryByText(/unavailable/i)).toBeNull();
  });

  it("renders zero credits and a learner without a league", async () => {
    vi.mocked(authRequest).mockImplementation(
      answer({
        ...answers,
        "/v1/me/credits": {
          ...wallet,
          available: 0,
          daily_free: { ...wallet.daily_free, available: 0 },
        },
        "/v1/gamification/league": { state: "not_joined" },
      }),
    );
    render(<SupportRail revision="/" />);
    expect(
      await screen.findByRole("link", { name: "0 credits" }),
    ).toHaveTextContent("0");
    expect(await screen.findByText("Not in a league yet")).toBeVisible();
  });

  it("treats a malformed wallet response as unavailable and re-reads after navigation", async () => {
    vi.mocked(authRequest).mockResolvedValue({ available: 5 });
    const { rerender } = render(<HeaderStats revision="/courses" />);
    await waitFor(() => expect(authRequest).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("link", { name: "5 credits" })).toBeNull();
    vi.mocked(authRequest).mockResolvedValue(wallet);
    rerender(<HeaderStats revision="/credits" />);
    expect(
      await screen.findByRole("link", { name: "1,240 credits" }),
    ).toBeVisible();
  });
});
