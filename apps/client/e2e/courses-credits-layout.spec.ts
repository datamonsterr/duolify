// Course collections and Credits tabs each stay on one row with whole labels.
// API-free: every /v1 call is mocked.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "./native-store-fixture";

const learner = {
  id: "10000000-0000-4000-8000-000000000001",
  display_name: "Learner",
  locale: "en",
  time_zone: "UTC",
  background: "",
  analytics_opt_out: true,
  welcome_state: "completed",
  tour_state: "completed",
};
const pricing = JSON.parse(
  readFileSync(
    new URL("../src/features/pricing/fixtures/approved.json", import.meta.url),
    "utf8",
  ),
);
const course = (id: string) => ({
  id,
  title: `Course ${id}`,
  description: "Plain course",
  progress: { lessons_total: 4, lessons_done: 1, current: null },
});
const wallet = {
  available: 120,
  daily_free: {
    available: 0,
    granted: 46,
    resets_at: "2026-11-24T00:00:00Z",
    timezone: "UTC",
  },
  purchased: 120,
  subscription: 0,
  reserved: 0,
  recent_activity: [],
};

async function seed(page: Page, courses: unknown[]) {
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "duolify.native-store-fixture",
      JSON.stringify({
        access_token: "layout-access",
        refresh_token: "layout-refresh",
        expires_in: 900,
      }),
    ),
  );
  await page.route("**/v1/**", (route) => route.fulfill({ json: [] }));
  await page.route("**/v1/me", (route) => route.fulfill({ json: learner }));
  await page.route("**/v1/courses/examples", (route) =>
    route.fulfill({
      json: {
        examples: [
          {
            slug: "sample",
            title: "Fixture example",
            description: "Learn the basics",
            lessons: 6,
            estimated_minutes: 25,
          },
        ],
      },
    }),
  );
  await page.route("**/v1/courses", (route) =>
    route.fulfill({ json: courses }),
  );
  await page.route("**/v1/pricing", (route) =>
    route.fulfill({ json: pricing }),
  );
  await page.route("**/v1/gamification/streak", (route) =>
    route.fulfill({ json: { current_days: 3, today_done: true } }),
  );
  await page.route("**/v1/me/credits", (route) =>
    route.fulfill({ json: wallet }),
  );
}

const viewports = [
  { name: "small phone", width: 360, height: 800 },
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 800 },
];
for (const { name, width, height } of viewports) {
  test.describe(`${name} ${width} by ${height}`, () => {
    test.use({ viewport: { width, height } });

    test("course tabs stay on one row and the first course is in view", async ({
      page,
    }) => {
      await seed(page, [course("a"), course("b")]);
      await page.goto("/courses");
      const tabs = page.getByRole("tablist").getByRole("tab");
      await expect(tabs).toHaveCount(2);
      const centers = await tabs.evaluateAll((nodes) =>
        nodes.map((tab) => {
          const rect = tab.getBoundingClientRect();
          return Math.round(rect.top + rect.height / 2);
        }),
      );
      expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(
        2,
      );
      await expect(page.getByText("Search courses")).toHaveCount(0);
      const card = page.locator(".courses-page .course-card").first();
      await expect(card).toBeVisible();
      const box = (await card.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(height);
    });

    test("streak and credits show once in the support rail or shell header", async ({
      page,
    }) => {
      await seed(page, [course("a")]);
      await page.goto("/courses");
      const header = page.locator(".courses-header");
      await expect(header).toBeVisible();
      const chips = header.getByRole("link", { name: /streak|credits/i });
      await expect(chips).toHaveCount(0);
      const stats = page.getByRole("group", { name: "Your progress" });
      await expect(stats.getByRole("link", { name: /streak/i })).toBeVisible();
      await expect(stats.getByRole("link", { name: /credits/i })).toHaveCount(
        1,
      );
      await expect(
        page.getByRole("link", { name: /^\d[\d,]* credits$/ }),
      ).toHaveCount(1);
    });

    test("empty My courses shows examples and one primary", async ({
      page,
    }) => {
      await seed(page, []);
      await page.goto("/courses");
      const empty = page.locator(".course-empty");
      await expect(empty).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Courses", level: 1 }),
      ).toBeInViewport();
      await expect(
        page.getByRole("link", { name: "Create a course" }),
      ).toHaveCount(1);
      await expect(
        page.getByRole("button", { name: "Start Fixture example" }),
      ).toBeVisible();
      await expect(page.locator(".example-courses .primary")).toHaveCount(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    });

    test("credits buttons size to content and keep whole labels", async ({
      page,
    }) => {
      await seed(page, []);
      await page.goto("/credits");
      await expect(
        page.getByRole("heading", { name: "Credits", level: 1 }),
      ).toBeVisible();
      const buttons = page.locator(".pricing button:visible");
      await expect(buttons.first()).toBeVisible();
      const main = (await page.locator("main").boundingBox())!;
      const rects = await buttons.evaluateAll((nodes) =>
        nodes.map((n) => {
          const r = n.getBoundingClientRect();
          return { w: r.width, h: r.height, text: n.textContent ?? "" };
        }),
      );
      expect(rects.length).toBeGreaterThan(2);
      for (const r of rects) {
        // A label never breaks mid-word onto a second line.
        expect(r.h, r.text).toBeLessThan(64);
        if (width >= 768) expect(r.w, r.text).toBeLessThan(main.width * 0.6);
      }
      const tabs = page
        .getByRole("tablist", { name: "Credit views" })
        .getByRole("tab");
      const tops = await tabs.evaluateAll((nodes) =>
        nodes.map((tab) => Math.round(tab.getBoundingClientRect().top)),
      );
      expect(new Set(tops).size).toBe(1);
      await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
      await tabs.first().press("ArrowRight");
      await expect(tabs.nth(1)).toBeFocused();
      await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

      const more = page
        .locator(".pricing-header")
        .getByRole("button", { name: "More", exact: true });
      await more.press("Enter");
      const refresh = page.getByRole("menuitem", { name: "Refresh prices" });
      await expect(refresh).toBeFocused();
      if (width < 768) {
        const sheet = await page
          .getByRole("dialog", { name: "More" })
          .boundingBox();
        expect(sheet!.y + sheet!.height).toBe(page.viewportSize()!.height);
      }
      await refresh.press("Escape");
      await expect(more).toBeFocused();
    });
  });
}

test("at 390px the example Start action clears Create and the bottom tabs on Learn", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, []);
  await page.goto("/");
  const start = page.getByRole("button", { name: "Start Fixture example" });
  const create = page
    .getByRole("link", { name: "Create a course" })
    .and(page.locator(".primary:visible"));
  await expect(start).toBeVisible();
  const tabs = page.locator(".bottom-tabs");
  await expect(tabs).toBeVisible();
  const bounds = async () => ({
    start: (await start.boundingBox())!,
    create: (await create.boundingBox())!,
    tabs: (await tabs.boundingBox())!,
  });
  await start.scrollIntoViewIfNeeded();
  const initial = await bounds();
  await testInfo.attach("390px action bounds", {
    body: JSON.stringify(initial, null, 2),
    contentType: "application/json",
  });
  expect(initial.start.y + initial.start.height).toBeLessThanOrEqual(
    initial.tabs.y,
  );
  expect(
    initial.start.y + initial.start.height <= initial.create.y ||
      initial.create.y + initial.create.height <= initial.start.y,
  ).toBe(true);
  await start.click({ trial: true });
});
