import { expect, test } from "./accounts-fixture";
import { apiBase } from "./servers";

// E22 UI-9: wallet and shop in plain money language (N4 labels, Pricing details disclosure).
const UUID = "6f138569-1c4e-4c58-9a1b-0d6f0b1a2c3d";
const wallet = {
  available: 226,
  check_in: 180,
  daily_free: {
    available: 28,
    granted: 46,
    resets_at: "2026-12-04T00:00:00+07:00",
    timezone: "Asia/Ho_Chi_Minh",
  },
  purchased: 198,
  subscription: 0,
  reserved: 90,
  reserved_note: "Held for lessons in progress",
  recent_activity: [
    {
      id: 4,
      date: "Dec 3 · 19:35",
      activity: `Settled · ${UUID}:content:164`,
      source: "Purchased",
      amount_display: "−70",
      amount: -70,
      kind: "spend",
    },
    {
      id: 3,
      date: "Dec 3 · 19:30",
      activity: `Reserved · ${UUID}:content:164`,
      source: "Purchased",
      amount_display: "−90 held",
      amount: -90,
      kind: "reserve",
    },
    {
      id: 2,
      date: "Dec 3 · 08:02",
      activity: "Daily check-in Credits",
      source: "Purchased",
      amount_display: "+180",
      amount: 180,
      kind: "check_in_grant",
    },
    {
      id: 1,
      date: "Dec 1 · 18:44",
      activity: "Purchase · 500 pack · verified",
      source: "Web card",
      amount_display: "+500",
      amount: 500,
      kind: "purchase",
    },
  ],
};

test.beforeEach(async ({ page, request }) => {
  await page.route("**/v1/pricing", async (route) => {
    await route.fulfill({
      response: await request.get(apiBase + "/v1/pricing"),
    });
  });
  await page.route("**/v1/me/credits**", (route) =>
    route.fulfill({ json: wallet }),
  );
});

for (const width of [1280, 390]) {
  test(`E22 UI-9 wallet is plain at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/credits");
    const main = page.getByRole("main");
    await expect(main.locator(".wallet-figure")).toHaveCount(1);
    await expect(main.locator(".wallet-figure")).toContainText("226");
    await expect(
      page.getByRole("meter", { name: "Daily free credits" }),
    ).toBeVisible();
    await expect(page.getByText("28 / 46")).toBeVisible();

    // Activity rows use N4 labels, never ids; the source is right for check-ins.
    const rows = page.getByTestId("wallet-activity-row");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1)).toContainText("Reserved · Lesson");
    await expect(rows.nth(1)).toContainText("−90 held");
    await expect(rows.nth(2)).toContainText("Daily check-in");
    await expect(rows.nth(2)).toContainText("Check-in");
    await expect(rows.nth(2)).not.toContainText("Purchased");
    await expect(rows.nth(3)).toContainText("Credit pack · 500");
    const text = (await main.innerText()).replace(/\s+/g, " ");
    expect(text).not.toMatch(/[0-9a-f]{8}-/i);
    expect(text).not.toMatch(/:content:|usd-[a-z]+-\d{4}/);

    // Tabs stay on one row.
    const tabs = page
      .getByRole("navigation", { name: "Credit views" })
      .getByRole("button");
    await expect(tabs).toHaveCount(3);
    const tops = await tabs.evaluateAll((els) =>
      els.map((e) => Math.round(e.getBoundingClientRect().top)),
    );
    expect(new Set(tops).size).toBe(1);

    // The pricing version lives in the disclosure.
    const details = main
      .locator("details", { hasText: "Pricing details" })
      .first();
    await expect(details.locator("summary")).toHaveText("Pricing details");
    await expect(details).not.toContainText(/^$/);
    await details.locator("summary").click();
    await expect(details).toContainText(/Approved pricing · /);
  });
}

test("E22 UI-9 shop fires pricing_version_exposed and keeps the unavailable checkout state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/credits");
  await page.getByRole("button", { name: "Shop" }).click();
  await expect(
    page.getByRole("heading", { name: "Make room for your next idea." }),
  ).toBeVisible();
  const exposed = await page.evaluate(() =>
    Object.keys(sessionStorage).filter(
      (k) => k.startsWith("pricing-exposure:") && k.includes(":pack_list:"),
    ),
  );
  expect(exposed.length).toBeGreaterThan(0);
  const live = page.getByRole("button", { name: "Checkout unavailable" });
  await expect(live).toBeDisabled();
  await expect(live).toHaveAttribute("data-unavailable");
  await expect(page.locator("#sale-requirements")).toBeVisible();
  const main = (await page.getByRole("main").innerText()).replace(/\s+/g, " ");
  expect(main).not.toMatch(/usd-[a-z-]+-\d{4}-\d{2}-\d{2}/);
});
