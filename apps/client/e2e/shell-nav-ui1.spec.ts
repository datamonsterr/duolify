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
  // Profile renders its hub only with a well-formed learner profile.
  await page.route("**/v1/me/profile", (route) =>
    route.fulfill({
      json: {
        learner_id: learner.id,
        setup_completed: true,
        text_limit: 600,
        goal: "",
        topic: "",
        background: "",
        level: "beginner",
        daily_minutes: null,
        daily_xp: null,
        reminder_enabled: null,
        reminder_time: "",
        locale: extra.locale ?? "en",
        time_zone: "UTC",
      },
    }),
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
  // The Leagues page adds a paging query, the shell does not.
  await page.route("**/v1/gamification/league**", (route) =>
    route.fulfill({
      json: {
        state: "active",
        week: { start: "2026-11-23", end: "2026-11-29", days_left: 5 },
        as_of: "2026-11-24T08:00:00Z",
        local_date: "2026-11-24",
        time_zone: "UTC",
        league: {
          name: "Dawn",
          tier: 1,
          members: 1,
          promotion_top: 1,
          demotion_from: 0,
        },
        self: { rank: 3, weekly_xp: 15, zone: "promotion" },
        rows: [],
        page: {
          offset: 0,
          limit: 20,
          total: 0,
          next_offset: null,
          prev_offset: null,
        },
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
  ["Quick notes", "/notes"],
  ["Profile", "/profile"],
] as const;

// Secondary routes and the destination that stays current on them.
const secondary = [
  ["/leagues", "Friends"],
  ["/bookmarks", "Quick notes"],
  ["/credits", "Profile"],
  ["/settings", "Profile"],
] as const;

test.describe("desktop 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the sidebar lists five destinations and marks the current one", async ({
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
    for (const [name, path] of destinations) {
      await page.goto(path);
      await expect(
        nav.getByRole("link", { name, exact: true }),
      ).toHaveAttribute("aria-current", "page");
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    }
    for (const [path, name] of secondary) {
      await page.goto(path);
      await expect(
        nav.getByRole("link", { name, exact: true }),
      ).toHaveAttribute("aria-current", "page");
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    }
  });

  test("Friends and Notes carry a two-item sub-navigation", async ({
    page,
  }) => {
    await seed(page);
    for (const [path, names, current] of [
      ["/friends", ["Friends", "Leagues"], "Friends"],
      ["/leagues", ["Friends", "Leagues"], "Leagues"],
      ["/notes", ["Notes", "Bookmarks"], "Notes"],
      ["/bookmarks", ["Notes", "Bookmarks"], "Bookmarks"],
    ] as const) {
      await page.goto(path);
      const sub = page.getByRole("navigation", { name: "Sections" });
      await expect(sub.getByRole("link")).toHaveText([...names]);
      await expect(sub.locator('[aria-current="page"]')).toHaveText(current);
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

  test("the flagged Marketplace link sits on Courses, which stays current", async ({
    page,
  }) => {
    await seed(page, false, { marketplace: true });
    await page.goto("/courses");
    const nav = page.locator(".sidebar").getByRole("navigation", {
      name: "Main",
    });
    await expect(nav.getByRole("link", { name: "Marketplace" })).toHaveCount(0);
    await page
      .getByRole("main")
      .getByRole("link", { name: "Marketplace", exact: true })
      .click();
    await expect(page).toHaveURL(/\/marketplace$/);
    await expect(
      nav.getByRole("link", { name: "Courses", exact: true }),
    ).toHaveAttribute("aria-current", "page");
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
  });
});

test.describe("tablet 1100", () => {
  test.use({ viewport: { width: 1100, height: 800 } });
  test("the rail is hidden and the header stats keep streak, goal and credits reachable", async ({
    page,
  }) => {
    await seed(page);
    await page.goto("/courses");
    await expect(page.locator(".support-rail")).toHaveCount(0);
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

  test("five tabs, and Profile lists its pages as navigation rows", async ({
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
      "Profile",
    ]);
    await tabs.getByRole("link", { name: "Profile" }).click();
    await expect(tabs.getByRole("link", { name: "Profile" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const hub = page.getByRole("navigation", { name: "Account" });
    await expect(hub.getByRole("link")).toHaveText(["Credits", "Settings"]);
    // Rows use the nav row style: icons take the text colour, no underline.
    for (const link of await hub.getByRole("link").all()) {
      const [text, icon, decoration] = await link.evaluate((node) => [
        getComputedStyle(node).color,
        getComputedStyle(node.querySelector("svg")!).color,
        getComputedStyle(node).textDecorationLine,
      ]);
      expect(icon).toBe(text);
      expect(decoration).toBe("none");
    }
    // One bordered list, rows split by dividers.
    await expect(hub).toHaveCSS("border-top-width", "1px");
    const rows = await hub.getByRole("link").all();
    await expect(rows[0]).toHaveCSS("border-top-width", "0px");
    for (const row of rows.slice(1))
      await expect(row).toHaveCSS("border-top-width", "1px");
  });

  test("the old More address lands on Profile", async ({ page }) => {
    await seed(page);
    await page.goto("/more");
    await expect(page).toHaveURL(/\/profile$/);
    await expect(
      page.getByRole("navigation", { name: "Account" }),
    ).toBeVisible();
  });

  test("the course switcher uses a filled tile, and chevrons mirror in Arabic only", async ({
    page,
  }) => {
    await seed(page, true);
    await page.goto("/profile");
    const tile = page.locator(".shell-header .course-tile");
    await expect(tile).toBeVisible();
    await expect(tile).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const chevrons = page.locator(".row-chevron, .switcher-chevron");
    for (const chevron of await chevrons.all())
      await expect(chevron).toHaveCSS("transform", "none");

    const arabic = await page.context().newPage();
    await seed(arabic, true, { locale: "ar" });
    await arabic.setViewportSize({ width: 390, height: 844 });
    await arabic.goto("/profile");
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
