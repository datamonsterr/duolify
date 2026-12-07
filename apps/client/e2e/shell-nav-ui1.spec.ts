// E22 UI-1 (tasks 3.1): full IA sidebar, support rail by width, header stats once, H1 focus ring.
// API-free: every /v1 call is mocked.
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
const wallet = {
  available: 120,
  daily_free: {
    available: 28,
    granted: 46,
    resets_at: "2026-11-24T00:00:00Z",
    timezone: "UTC",
  },
  purchased: 120,
  subscription: 0,
  reserved: 0,
  recent_activity: [],
};
const course = {
  id: "20000000-0000-4000-8000-000000000001",
  title: "Astronomy basics",
  description: "Stars and planets",
  progress: { lessons_total: 4, lessons_done: 1, current: null },
};
async function seed(
  page: Page,
  withCourse = false,
  extra: { locale?: string; marketplace?: boolean } = {},
) {
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "duolify.native-store-fixture",
      JSON.stringify({
        access_token: "shell-access",
        refresh_token: "shell-refresh",
        expires_in: 900,
      }),
    ),
  );
  await page.route("**/v1/**", (route) => route.fulfill({ json: [] }));
  await page.route("**/v1/me", (route) =>
    route.fulfill({ json: { ...learner, locale: extra.locale ?? "en" } }),
  );
  await page.route("**/v1/features", (route) =>
    route.fulfill({
      json: { marketplace_enabled: extra.marketplace === true },
    }),
  );
  await page.route("**/v1/gamification", (route) =>
    route.fulfill({ json: { daily_xp: 23, daily_goal: 46 } }),
  );
  await page.route("**/v1/gamification/streak", (route) =>
    route.fulfill({
      json: { current_days: 3, today_done: true, freezes: { held: 1, cap: 2 } },
    }),
  );
  await page.route("**/v1/gamification/league", (route) =>
    route.fulfill({
      json: {
        state: "active",
        league: { name: "Dawn", tier: 1 },
        self: { rank: 3, weekly_xp: 15, zone: "promotion" },
      },
    }),
  );
  await page.route("**/v1/me/credits", (route) =>
    route.fulfill({ json: wallet }),
  );
  if (withCourse)
    await page.route("**/v1/courses", (route) =>
      route.fulfill({
        json: { courses: [course], active_course_id: course.id },
      }),
    );
}

const destinations = [
  ["Learn", "/"],
  ["Courses", "/courses"],
  ["Friends", "/friends"],
  ["Leagues", "/leagues"],
  ["Quick notes", "/notes"],
  ["Bookmarks", "/bookmarks"],
  ["Credits", "/credits"],
  ["Profile", "/profile"],
  ["Settings", "/settings"],
] as const;

test.describe("desktop 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the sidebar lists every destination and marks the current one", async ({
    page,
  }) => {
    await seed(page);
    await page.goto("/");
    const nav = page.locator(".sidebar").getByRole("navigation", {
      name: "Main",
    });
    await expect(nav.getByRole("link")).toHaveText(
      destinations.map(([name]) => name),
    );
    await expect(nav.getByRole("separator")).toHaveCount(1);
    for (const [name, path] of destinations) {
      await page.goto(path);
      await expect(
        nav.getByRole("link", { name, exact: true }),
      ).toHaveAttribute("aria-current", "page");
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    }
  });

  test("the 280px support rail holds the stats once and every item has a route", async ({
    page,
  }) => {
    await seed(page);
    await page.goto("/courses");
    const rail = page.getByRole("complementary", { name: "Your progress" });
    await expect(rail).toBeVisible();
    expect((await rail.boundingBox())!.width).toBeCloseTo(280, 0);
    await expect(page.locator(".shell-header")).toHaveCount(0);
    await expect(
      rail.getByRole("link", { name: "3 day streak" }),
    ).toHaveAttribute("href", "/streak");
    await expect(
      rail.getByRole("link", { name: /Daily goal/ }),
    ).toHaveAttribute("href", "/streak");
    await expect(rail.getByRole("link", { name: /League/ })).toHaveAttribute(
      "href",
      "/leagues",
    );
    await expect(rail.getByRole("link", { name: /^Credits/ })).toHaveAttribute(
      "href",
      "/credits",
    );
    // The balance is shown once: the sidebar and the Courses page carry no second pill.
    await expect(page.getByRole("link", { name: "120 credits" })).toHaveCount(
      1,
    );
    await expect(page.getByText("120 credits")).toHaveCount(1);
    await expect(page.locator(".sidebar .sidebar-stats")).toHaveCount(0);
  });

  test("no focus ring on the H1 after a mouse navigation, a ring after keyboard navigation", async ({
    page,
  }) => {
    await seed(page);
    await page.goto("/");
    const heading = page.locator("main h1");
    await expect(heading).toBeFocused();
    const ring = () =>
      heading.evaluate((node) => {
        const style = getComputedStyle(node);
        return `${style.outlineStyle} ${style.outlineWidth}`;
      });
    await expect.poll(ring).toMatch(/^none /);
    const nav = page.locator(".sidebar").getByRole("navigation", {
      name: "Main",
    });
    await nav.getByRole("link", { name: "Courses", exact: true }).click();
    await expect(page).toHaveURL(/\/courses$/);
    await expect(heading).toBeFocused();
    await expect.poll(ring).toMatch(/^none /);

    await nav.getByRole("link", { name: "Friends", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/friends$/);
    await expect(heading).toBeFocused();
    await expect.poll(ring).toBe("solid 3px");

    // A later mouse navigation clears the ring again.
    await nav.getByRole("link", { name: "Courses", exact: true }).click();
    await expect(page).toHaveURL(/\/courses$/);
    await expect(heading).toBeFocused();
    await expect.poll(ring).toMatch(/^none /);
  });

  test("the flagged Marketplace link follows Courses in the sidebar and is current on its page", async ({
    page,
  }) => {
    await seed(page, false, { marketplace: true });
    await page.goto("/marketplace");
    const nav = page.locator(".sidebar").getByRole("navigation", {
      name: "Main",
    });
    const link = nav.getByRole("link", { name: "Marketplace", exact: true });
    await expect(link).toHaveAttribute("aria-current", "page");
    const names = await nav.getByRole("link").allTextContents();
    expect(names.indexOf("Marketplace")).toBe(names.indexOf("Courses") + 1);
  });

  test("Arabic keeps the sidebar layout (styled by class, not by the translated label) and mirrors nothing it should not", async ({
    page,
  }) => {
    await seed(page, false, { locale: "ar" });
    await page.goto("/courses");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    const nav = page.locator(".sidebar nav.sidebar-nav");
    await expect(nav).toBeVisible();
    await expect(nav).not.toHaveAttribute("aria-label", "Main");
    await expect(nav).toHaveCSS("display", "flex");
    await expect(nav).toHaveCSS("flex-direction", "column");
    await expect(nav.locator("[role=group]").first()).toHaveCSS(
      "display",
      "grid",
    );
    await expect(nav.getByRole("separator")).toHaveCSS(
      "border-top-width",
      "1px",
    );
  });
});

test.describe("tablet 1100", () => {
  test.use({ viewport: { width: 1100, height: 800 } });
  test("the rail is hidden and the header stats keep streak, goal and credits reachable", async ({
    page,
  }) => {
    await seed(page);
    await page.goto("/courses");
    await expect(page.getByRole("complementary")).toHaveCount(0);
    const header = page.locator(".shell-header");
    await expect(header).toBeVisible();
    await expect(
      header.getByRole("link", { name: "3 day streak" }),
    ).toBeVisible();
    await expect(
      header.getByRole("link", { name: "23 of 46 XP today" }),
    ).toBeVisible();
    await expect(header.getByRole("link", { name: "120 credits" })).toHaveCount(
      1,
    );
    await expect(page.getByRole("link", { name: "120 credits" })).toHaveCount(
      1,
    );
  });
});

test.describe("phone 390", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("header: course switcher left, labelled streak and credits right, shown once", async ({
    page,
  }) => {
    await seed(page, true);
    await page.goto("/courses");
    const header = page.locator(".shell-header");
    const switcher = header.getByRole("link", { name: /Astronomy basics/ });
    await expect(switcher).toBeVisible();
    const stats = header.getByRole("group", { name: "Your progress" });
    await expect(
      stats.getByRole("link", { name: "3 day streak" }),
    ).toBeVisible();
    await expect(
      stats.getByRole("link", { name: "120 credits" }),
    ).toBeVisible();
    const left = (await switcher.boundingBox())!;
    const right = (await stats.boundingBox())!;
    expect(left.x).toBeLessThan(right.x);
    // The old "Credits / N credits" text link and the Courses gem pill are gone.
    await expect(page.locator(".credit-shortcut")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /credits/i })).toHaveCount(1);
    await expect(page.getByText("120 credits")).toHaveCount(0);
  });

  test("five tabs plus More, and More lists the rest as navigation rows", async ({
    page,
  }) => {
    await seed(page);
    await page.goto("/");
    const tabs = page.locator(".bottom-tabs");
    await expect(tabs.getByRole("link")).toHaveText([
      "Learn",
      "Courses",
      "Friends",
      "Notes",
      "More",
    ]);
    await tabs.getByRole("link", { name: "More" }).click();
    await expect(tabs.getByRole("link", { name: "More" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const more = page.getByRole("navigation", { name: "More destinations" });
    await expect(more.getByRole("link")).toHaveText([
      "Leagues",
      "Bookmarks",
      "Credits",
      "Profile",
      "Settings",
    ]);
    // Rows use the nav row style: icons take the text colour, no underline.
    for (const link of await more.getByRole("link").all()) {
      const [text, icon, decoration] = await link.evaluate((node) => [
        getComputedStyle(node).color,
        getComputedStyle(node.querySelector("svg")!).color,
        getComputedStyle(node).textDecorationLine,
      ]);
      expect(icon).toBe(text);
      expect(decoration).toBe("none");
    }
    // One bordered list, rows split by dividers.
    await expect(more).toHaveCSS("border-top-width", "1px");
    const rows = await more.getByRole("link").all();
    await expect(rows[0]).toHaveCSS("border-top-width", "0px");
    for (const row of rows.slice(1))
      await expect(row).toHaveCSS("border-top-width", "1px");
  });

  test("the flagged Marketplace row sits in More, and the More tab is current on its page", async ({
    page,
  }) => {
    await seed(page, false, { marketplace: true });
    await page.goto("/more");
    const more = page.getByRole("navigation", { name: "More destinations" });
    await expect(more.getByRole("link", { name: "Marketplace" })).toBeVisible();
    await page.goto("/marketplace");
    await expect(
      page.locator(".bottom-tabs").getByRole("link", { name: "More" }),
    ).toHaveAttribute("aria-current", "page");
  });

  test("the course switcher uses a filled tile, and chevrons mirror in Arabic only", async ({
    page,
  }) => {
    await seed(page, true);
    await page.goto("/more");
    const tile = page.locator(".shell-header .course-tile");
    await expect(tile).toBeVisible();
    await expect(tile).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const chevrons = page.locator(".row-chevron, .switcher-chevron");
    for (const chevron of await chevrons.all())
      await expect(chevron).toHaveCSS("transform", "none");

    const arabic = await page.context().newPage();
    await seed(arabic, true, { locale: "ar" });
    await arabic.setViewportSize({ width: 390, height: 844 });
    await arabic.goto("/more");
    await expect(arabic.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(arabic.locator(".switcher-chevron")).toHaveCSS(
      "transform",
      "matrix(-1, 0, 0, 1, 0, 0)",
    );
    await expect(arabic.locator(".row-chevron").first()).toHaveCSS(
      "transform",
      "matrix(-1, 0, 0, 1, 0, 0)",
    );
  });

  test("the onboarding tour still finds its credits step on a phone", async ({
    page,
  }) => {
    await seed(page, true);
    await page.goto("/courses");
    await expect(
      page.locator('.shell-header [data-tour="credits"]'),
    ).toBeVisible();
  });
});
