import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import posthog from "posthog-js/dist/module.no-external";
import approved from "../pricing/fixtures/approved.json";
import { PricingView } from "../pricing/PricingView";
import { QuotePanel } from "../pricing/QuotePanel";
import { quoteAPI } from "../pricing/quotes";
import { api } from "../../lib/api";
import { configureAnalytics } from "../../lib/analytics";
import { credentialStore, session } from "../accounts/session";
import type { WalletResponse } from "./types";

vi.mock("posthog-js/dist/module.no-external", () => ({
  default: {
    init: vi.fn(),
    capture: vi.fn(),
    has_opted_out_capturing: () => false,
    opt_in_capturing: vi.fn(),
    opt_out_capturing: vi.fn(),
    identify: vi.fn(),
  },
}));

const UUID = "6f138569-1c4e-4c58-9a1b-0d6f0b1a2c3d";
const wallet: WalletResponse = {
  available: 226,
  check_in: 180,
  daily_free: {
    available: 28,
    granted: 46,
    resets_at: "2026-12-04T00:00:00Z",
    timezone: "Asia/Ho_Chi_Minh",
  },
  purchased: 198,
  subscription: 0,
  reserved: 90,
  reserved_note: "Held for lessons in progress",
  plan: {
    plan_id: "plus",
    name: "Plus",
    pricing_version: approved.version,
    entitlement_version: "ent-2026-11-08",
    monthly_credits: 1600,
    benefits: ["Priority generation"],
    concurrent_generation: 2,
    paid_through: "2027-01-01T00:00:00Z",
    active: true,
    channel: "web",
    management_url: "https://billing.example.test/manage",
  },
  recent_activity: [
    {
      id: 6,
      date: "Dec 3 · 19:35",
      activity: `Settled · ${UUID}:content:164`,
      source: "Purchased",
      amount_display: "−70",
      amount: -70,
      kind: "spend",
    },
    {
      id: 5,
      date: "Dec 3 · 19:30",
      activity: `Reserved · ${UUID}:content:164`,
      source: "Purchased",
      amount_display: "−90 held",
      amount: -90,
      kind: "reserve",
    },
    {
      id: 4,
      date: "Dec 3 · 08:02",
      activity: "Daily check-in Credits",
      source: "Purchased",
      amount_display: "+180",
      amount: 180,
      kind: "check_in_grant",
    },
    {
      id: 3,
      date: "Dec 2 · 09:00",
      activity: `Subscription · ${UUID}`,
      source: "Purchased",
      amount_display: "+1,600",
      amount: 1600,
      kind: "subscription_grant",
    },
    {
      id: 2,
      date: "Dec 1 · 18:44",
      activity: "Purchase · 500 pack · verified",
      source: "Web card",
      amount_display: "+500",
      amount: 500,
      kind: "purchase",
    },
    {
      id: 1,
      date: "Dec 1 · 08:00",
      activity: "Daily free credits granted",
      source: "Purchased",
      amount_display: "+46",
      amount: 46,
      kind: "daily_grant",
    },
  ],
};

// Learner-facing text outside a "Pricing details" disclosure must not carry ids or versions.
const DENY = [
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  /[0-9a-f]{8}-…/i,
  /\b[a-z]+(?:-[a-z]+)*-\d{4}-\d{2}-\d{2}\b/, // usd-launch-2026-11-08, ent-2026-11-08
  /\bv\d+\b/,
  /:content:|:narration:|\b(?:re|dp|ch|pi|py|cs|in|sub|evt|txn)_[A-Za-z0-9]+/,
  /check_in_grant|check_in_bonus|subscription_grant|daily_grant/,
];
function outsideDetails(root: HTMLElement) {
  const copy = root.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("details").forEach((d) => {
    const summary = d.querySelector("summary")?.textContent ?? "";
    d.replaceWith(copy.ownerDocument.createTextNode(summary));
  });
  return copy.textContent ?? "";
}
const EXACT = [
  UUID,
  "6f138569",
  approved.version,
  "ent-2026-11-08",
  "next-usd-2026-12-01",
  "usd-owner-replan-baseline",
  ":content:164",
];
function expectNoDeny(root: HTMLElement) {
  const text = outsideDetails(root);
  for (const exact of EXACT) expect(text).not.toContain(exact);
  for (const re of DENY) expect(text).not.toMatch(re);
}

function view() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PricingView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(posthog.capture).mockClear();
  sessionStorage.clear();
  configureAnalytics({
    learnerId: crypto.randomUUID(),
    optedOut: false,
    platform: "web",
  });
  vi.spyOn(api, "pricing").mockResolvedValue({
    ...approved,
    sales_enabled: false,
    next_scheduled: {
      version: "next-usd-2026-12-01",
      effective_from: "2026-12-01T00:00:00Z",
    },
  } as never);
  vi.spyOn(credentialStore, "read").mockResolvedValue({
    access_token: "fixture",
    refresh_token: "fixture",
    expires_in: 900,
  });
  vi.spyOn(session, "request").mockResolvedValue(wallet);
});

describe("wallet in plain money language", () => {
  it("shows one available figure, a daily meter and rows, not four equal cards", async () => {
    const { container } = view();
    await screen.findByText("Check-in credits");
    const main = container;
    expect(main.querySelectorAll(".wallet-figure")).toHaveLength(1);
    expect(within(main).getByText("226")).toBeVisible();
    expect(within(main).queryByText(/^\d+ · \d+$/)).toBeNull();
    expect(
      screen.getByRole("meter", { name: "Daily free credits" }),
    ).toHaveAttribute("aria-valuenow", "28");
    expect(screen.getByText("28 / 46")).toBeVisible();
    for (const label of ["Purchased", "Held for lessons", "Subscription"])
      expect(
        within(main.querySelector(".wallet-rows") as HTMLElement).getByText(
          label,
        ),
      ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "View credit options" }),
    ).toBeNull();
    expect(screen.getByText("Never expires")).toBeVisible();
  });

  it("offers one violet Get credits action that opens the shop", async () => {
    view();
    await screen.findByText("Check-in credits");
    const get = screen.getByRole("button", { name: "Get credits" });
    expect(get).toHaveClass("wallet-get-credits");
    fireEvent.click(get);
    expect(await screen.findByRole("radio", { name: /Try/ })).toBeVisible();
  });

  it("renders activity as a table with header and cell association", async () => {
    view();
    await screen.findByText("Daily check-in");
    const table = screen.getByRole("table", { name: "Recent activity" });
    const heads = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(heads).toEqual(["Date", "Activity", "From", "Amount"]);
    const rows = within(table).getAllByTestId("wallet-activity-row");
    expect(rows).toHaveLength(6);
    expect(within(rows[1]).getAllByRole("cell")).toHaveLength(4);
    const held = within(rows[1]).getByText("−90 held");
    expect(held.closest("bdi")).not.toBeNull();
    expect(held.closest("td")).toHaveClass("wallet-amount-held");
  });

  it("puts meter semantics on the whole track and states when there is no daily allowance", async () => {
    const { unmount } = view();
    await screen.findByText("Check-in credits");
    const meter = screen.getByRole("meter", { name: "Daily free credits" });
    expect(meter).toHaveClass("wallet-meter-container");
    expect(meter.querySelector(".wallet-meter-fill")).not.toBeNull();
    unmount();
    vi.mocked(session.request).mockResolvedValue({
      ...wallet,
      daily_free: { ...wallet.daily_free, available: 0, granted: 0 },
    });
    view();
    await screen.findByText("Check-in credits");
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.getByText("No daily free credits today")).toBeVisible();
  });

  it("uses small segmented controls for views and offer types", async () => {
    const { container } = view();
    await screen.findByText("Check-in credits");
    expect(
      container.querySelector(".pricing-seg[aria-label='Credit views']"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Shop" }));
    await screen.findByRole("radio", { name: /Try/ });
    expect(
      container.querySelector(".pricing-seg[aria-label='Offer type']"),
    ).not.toBeNull();
  });

  it.each(["Web", "Duolify Android"])(
    "keeps Shop copy plain in the info panel and disclosure on %s",
    async (userAgent) => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
      const { container } = view();
      await screen.findByText("Check-in credits");
      const walletReset = screen.getAllByText(/^Resets \d\d:\d\d /)[0]
        .textContent as string;
      fireEvent.click(screen.getByRole("button", { name: "Shop" }));
      await screen.findByRole("radio", { name: /Try/ });
      const panel = container.querySelector(".pricing-credit") as HTMLElement;
      expect(
        Array.from(panel.querySelectorAll("p"), (p) => p.textContent),
      ).toEqual([
        "Current balance: 226",
        walletReset,
        "Daily credits pay for notes and tutor chat",
      ]);

      const details = container.querySelector(
        "fieldset.pricing-offers + details",
      );
      expect(details).toHaveTextContent(
        `Approved pricing · ${approved.version} · Effective`,
      );
      expect(details).not.toHaveTextContent(
        /Permitted channel|illustrative preview|live payment channels|verified store billing is configured|no external checkout is offered/i,
      );
    },
  );

  it("lists each offer's version in one closed disclosure directly under its offer cards", async () => {
    const { container } = view();
    await screen.findByText("Check-in credits");
    fireEvent.click(screen.getByRole("button", { name: "Shop" }));
    await screen.findByRole("radio", { name: /Try/ });
    const offers = container.querySelector(
      "fieldset.pricing-offers",
    ) as HTMLElement;
    const details = offers.nextElementSibling as HTMLDetailsElement;
    expect(details.tagName).toBe("DETAILS");
    expect(details).not.toHaveAttribute("open");
    expect(offers.querySelector("details")).toBeNull();
    for (const pack of approved.packs)
      expect(details).toHaveTextContent(`${pack.name} · ${approved.version}`);
    fireEvent.click(screen.getByRole("button", { name: "Plans" }));
    const plans = container.querySelector(
      "fieldset.pricing-offers",
    ) as HTMLElement;
    const planDetails = plans.nextElementSibling as HTMLElement;
    expect(planDetails.tagName).toBe("DETAILS");
    for (const plan of approved.plans)
      expect(planDetails).toHaveTextContent(
        `${plan.name} · ${approved.version}`,
      );
  });

  it("maps every activity row to learner copy and the right source (check-in, purchase, subscription)", async () => {
    view();
    await screen.findByText("Daily check-in");
    const rows = screen.getAllByTestId("wallet-activity-row");
    const text = (i: number) => rows[i].textContent ?? "";
    expect(text(0)).toContain("Credits used");
    expect(text(1)).toContain("Reserved · AI action");
    expect(text(1)).toContain("−90 held");
    expect(text(2)).toContain("Daily check-in");
    expect(text(2)).toContain("Check-in");
    expect(text(2)).not.toContain("Purchased");
    expect(text(3)).toContain("Monthly plan credits");
    expect(text(3)).toContain("Subscription");
    expect(text(4)).toContain("Credit pack · 500");
    expect(text(4)).toContain("Purchased");
    expect(text(5)).toContain("Daily free credits");
  });

  it("deny-list: no ids, versions or raw kinds outside Pricing details on wallet, shop and costs", async () => {
    const { container } = view();
    await screen.findByText("Daily check-in");
    expectNoDeny(container);
    fireEvent.click(screen.getByRole("button", { name: "Shop" }));
    await screen.findByRole("heading", {
      name: "Make room for your next idea.",
    });
    expectNoDeny(container);
    fireEvent.click(screen.getByRole("button", { name: "Plans" }));
    expectNoDeny(container);
    fireEvent.click(screen.getByRole("button", { name: "Costs" }));
    expectNoDeny(container);
  });

  it("keeps the approved version inside a Pricing details disclosure beside the prices", async () => {
    const { container } = view();
    await screen.findByText("Daily check-in");
    const walletDetails = container.querySelector(
      "details",
    ) as HTMLDetailsElement;
    expect(within(walletDetails).getByText("Pricing details")).toBeVisible();
    expect(walletDetails).not.toHaveAttribute("open");
    expect(walletDetails).toHaveTextContent(approved.version);
    fireEvent.click(screen.getByRole("button", { name: "Shop" }));
    await screen.findByRole("radio", { name: /Try/ });
    const shopDetails = container.querySelectorAll("details");
    expect(shopDetails.length).toBeGreaterThan(0);
    expect(
      Array.from(shopDetails).some((d) =>
        d.textContent?.includes(approved.version),
      ),
    ).toBe(true);
  });

  it("still emits pricing_version_exposed on the shop with the disclosure closed", async () => {
    view();
    await screen.findByText("Daily check-in");
    fireEvent.click(screen.getByRole("button", { name: "Shop" }));
    await screen.findByRole("radio", { name: /Try/ });
    expect(posthog.capture).toHaveBeenCalledWith(
      "pricing_version_exposed",
      expect.objectContaining({
        pricing_version: approved.version,
        surface: "pack_list",
      }),
    );
  });

  it("shows the quote version only in Pricing details and still emits both quote events", async () => {
    vi.spyOn(quoteAPI, "create").mockResolvedValue({
      id: "44444444-4444-4444-8444-444444444444",
      pricing_version: "quote-usd-2026-11-08",
      action: "lesson_content",
      currency: "USD",
      content_ceiling: 140,
      audio_ceiling: 0,
      daily_free_eligible: false,
      expires_at: new Date(Date.now() + 60000).toISOString(),
      accepted: false,
    });
    const { container } = render(<QuotePanel />);
    fireEvent.click(screen.getByRole("button", { name: "Get action quote" }));
    await screen.findByText("Content ceiling: 140 credits");
    const summary = await screen.findByText("Pricing details");
    expectNoDeny(container);
    expect(summary.closest("details")).toHaveTextContent(
      "Original terms · quote-usd-2026-11-08",
    );
    expect(posthog.capture).toHaveBeenCalledWith(
      "pricing_version_exposed",
      expect.objectContaining({
        pricing_version: "quote-usd-2026-11-08",
        surface: "quote",
      }),
    );
    expect(posthog.capture).toHaveBeenCalledWith(
      "action_quote_shown",
      expect.objectContaining({ pricing_version: "quote-usd-2026-11-08" }),
    );
  });

  it("keeps the live checkout button dashed with its reason", async () => {
    view();
    await screen.findByText("Daily check-in");
    fireEvent.click(screen.getByRole("button", { name: "Shop" }));
    const live = await screen.findByRole("button", {
      name: "Checkout unavailable",
    });
    expect(live).toBeDisabled();
    expect(live).toHaveAttribute("data-unavailable");
    expect(live).toHaveAttribute("aria-describedby", "sale-requirements");
    expect(document.getElementById("sale-requirements")).toHaveAttribute(
      "role",
      "status",
    );
    expect(live).toHaveAccessibleDescription("Purchases aren’t available yet.");
    expect(
      screen.getByRole("button", { name: "Preview checkout" }),
    ).toHaveAccessibleDescription("Purchases aren’t available yet.");
  });
});
