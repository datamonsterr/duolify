import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./accounts-fixture";
import { apiBase } from "./servers";

// E22 UI-9: wallet and shop in plain money language (N4 labels, Pricing details disclosure).
const UUID = "6f138569-1c4e-4c58-9a1b-0d6f0b1a2c3d";
const shopOperationalCopy =
  /Permitted channel|illustrative preview|live payment channels|verified store billing is configured|no external checkout is offered|price catalogue only|billing verification|verified payment products|launch approval|preparing illustrative checkout/i;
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

// Text a learner sees: the page text with every "Pricing details" body removed.
async function learnerText(page: Page) {
  return page.getByRole("main").evaluate((main) => {
    const copy = main.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("details").forEach((d) => {
      const summary = d.querySelector("summary")?.textContent ?? "";
      d.replaceWith(document.createTextNode(summary));
    });
    return (copy.textContent ?? "").replace(/\s+/g, " ");
  });
}
async function expectNoLeaks(page: Page, request: APIRequestContext) {
  const text = await learnerText(page);
  const { version } = await (await request.get(apiBase + "/v1/pricing")).json();
  for (const leak of [
    version,
    "usd-owner-replan-baseline",
    UUID,
    ":content:164",
  ])
    expect(text).not.toContain(leak);
  expect(text).not.toMatch(/[0-9a-f]{8}-/i);
  expect(text).not.toMatch(/\b[a-z]+(?:-[a-z0-9]+)*-\d{4}-\d{2}-\d{2}\b/);
}

for (const width of [1280, 390]) {
  test(`E22 UI-9 wallet is plain at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/credits");
    const main = page.getByRole("main");
    await expect(main.locator(".wallet-figure")).toHaveCount(1);
    await expect(main.locator(".wallet-figure")).toContainText("226");
    const meter = page.getByRole("meter", { name: "Daily free credits" });
    await expect(meter).toBeVisible();
    await expect(page.getByText("28 / 46")).toBeVisible();
    await expect(main.getByText("Check-in credits")).toBeVisible();
    await expect(main.getByText("Never expires")).toBeVisible();

    // Activity is a real table: N4 labels, ids never shown, check-ins are not "Purchased".
    const table = page.getByRole("table", { name: "Recent activity" });
    await expect(table.getByRole("columnheader")).toHaveText([
      "Date",
      "Activity",
      "From",
      "Amount",
    ]);
    const rows = page.getByTestId("wallet-activity-row");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText("Credits used");
    await expect(rows.nth(1)).toContainText("Reserved · AI action");
    await expect(rows.nth(1)).toContainText("−90 held");
    await expect(rows.nth(2)).toContainText("Daily check-in");
    await expect(rows.nth(2)).toContainText("Check-in");
    await expect(rows.nth(2)).not.toContainText("Purchased");
    await expect(rows.nth(3)).toContainText("Credit pack · 500");
    await expectNoLeaks(page, request);

    // Segmented control stays on one row.
    const tabs = page
      .getByRole("navigation", { name: "Credit views" })
      .getByRole("button");
    await expect(tabs).toHaveCount(3);
    const tops = await tabs.evaluateAll((els) =>
      els.map((e) => Math.round(e.getBoundingClientRect().top)),
    );
    expect(new Set(tops).size).toBe(1);

    if (width >= 768) {
      // Desktop: Available, daily meter and rows in three columns; Get credits at the top right.
      const lefts = await main
        .locator(".wallet-columns > *")
        .evaluateAll((els) =>
          els.map((e) => Math.round(e.getBoundingClientRect().left)),
        );
      expect(new Set(lefts).size).toBe(3);
      const get = main.getByRole("button", { name: "Get credits" });
      const button = (await get.boundingBox())!;
      const rightColumn = (await main
        .locator(".wallet-columns > :last-child")
        .boundingBox())!;
      expect(button.x + button.width / 2).toBeGreaterThan(rightColumn.x);
      expect(button.y + button.height).toBeLessThan(rightColumn.y);
    }

    // The disclosure is closed, opens from the keyboard and shows the version.
    const details = main
      .locator("details", { hasText: "Pricing details" })
      .last();
    await expect(details).not.toHaveAttribute("open", "");
    await details.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(details).toHaveAttribute("open", "");
    await expect(details).toContainText(/Approved pricing · /);
    await page.keyboard.press("Enter");
    await expect(details).not.toHaveAttribute("open", "");
  });
}

test("E22 UI-9 shop: plain panel and expanded pricing details, exposure event, dashed checkout", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/credits");
  const walletReset = await page
    .getByText(/^Resets \d\d:\d\d /)
    .first()
    .innerText();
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

  const panel = page.locator(".pricing-credit");
  await expect(panel.locator("p")).toHaveText([
    "Current balance: 226",
    walletReset,
    "Daily credits pay for notes and tutor chat",
  ]);

  const offers = page.locator("fieldset.pricing-offers");
  await expect(offers.locator("details")).toHaveCount(0);
  const details = page.locator("fieldset.pricing-offers + details");
  await expect(details).toHaveCount(1);
  await expect(details).not.toHaveAttribute("open", "");
  await expectNoLeaks(page, request);
  expect
    .soft(await learnerText(page), "collapsed Shop copy")
    .not.toMatch(shopOperationalCopy);
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  const { version, effective_from } = await (
    await request.get(apiBase + "/v1/pricing")
  ).json();
  const effective = new Date(effective_from).toLocaleDateString("en", {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  await expect(
    details.getByText(
      `Approved pricing · ${version} · Effective ${effective} (UTC)`,
    ),
  ).toBeVisible();
  expect
    .soft(await page.getByRole("main").innerText(), "expanded Shop copy")
    .not.toMatch(shopOperationalCopy);

  const live = page.getByRole("button", { name: "Checkout unavailable" });
  const preview = page.getByRole("button", { name: "Preview checkout" });
  await expect(live).toBeDisabled();
  await expect(live).toHaveAttribute("data-unavailable");
  const availability = "Purchases aren’t available yet.";
  await expect(page.getByText(availability, { exact: true })).toHaveCount(1);
  await expect(
    page.getByRole("status").filter({ hasText: availability }),
  ).toBeVisible();
  await expect(live).toHaveAccessibleDescription(availability);
  await expect(preview).toHaveAccessibleDescription(availability);
});

test("E22 UI-9 Shop uses plain status while preview checkout is pending", async ({
  page,
}) => {
  let finishCheckout!: () => void;
  const checkoutPending = new Promise<void>((resolve) => {
    finishCheckout = resolve;
  });
  await page.route("**/v1/credits/checkouts", async (route) => {
    await checkoutPending;
    await route.fulfill({ status: 503 });
  });
  await page.goto("/credits");
  await page.getByRole("button", { name: "Shop" }).click();
  await page.getByRole("radio", { name: "Try" }).check();
  const preview = page.getByRole("button", { name: "Preview checkout" });
  await expect(preview).toBeEnabled();
  try {
    await preview.click();
    const busy = page.getByRole("status").filter({ hasText: /^Preparing/ });
    await expect(busy).toBeVisible();
    expect(await busy.innerText()).not.toMatch(shopOperationalCopy);
    await expect(busy).toHaveText("Preparing checkout preview…");
    await expect(preview).toBeDisabled();
  } finally {
    finishCheckout();
  }
  await expect(page.getByRole("alert")).toContainText("Checkout unavailable.");
  await expect(preview).toBeEnabled();
});

test("E22 UI-9 each Shop offer group starts with closed pricing details", async ({
  page,
}) => {
  await page.goto("/credits");
  await page.getByRole("button", { name: "Shop" }).click();
  const details = page.locator("fieldset.pricing-offers + details");
  const summary = details.getByText("Pricing details", { exact: true });
  await expect(details).not.toHaveAttribute("open", "");
  await summary.click();
  await expect(details).toHaveAttribute("open", "");

  await page.getByRole("button", { name: "Plans", exact: true }).click();
  await expect(details).not.toHaveAttribute("open", "");
  await expect(details).toContainText("Effective");
  await summary.click();
  await expect(details).toHaveAttribute("open", "");

  await page.getByRole("button", { name: "Credit packs" }).click();
  await expect(details).not.toHaveAttribute("open", "");
});
