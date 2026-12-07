import { test, expect, resetTokens } from "./accounts-fixture";
import { courses } from "../src/mocks/handlers";

test.afterEach(() => resetTokens());

test("Exit returns to the course and reopening preserves the current slide", async ({
  page,
}) => {
  await page.route("http://localhost:8080/courses/astronomy", (route) =>
    route.fulfill({ json: courses[0] }),
  );
  await page.goto("/course/astronomy");
  await page.getByRole("link", { name: /Start lesson/ }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("link", { name: "Exit lesson" }).click();
  await page.getByRole("link", { name: /Start lesson/ }).click();
  await expect(page.getByText("Slide 2 of 3", { exact: true })).toBeVisible();
});

test("panel drafts and tab scroll survive resize, close and return navigation", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/lesson/sky");
  await page.getByRole("button", { name: "Quick note", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Your note" })
    .fill("A private draft about the sky");
  await page.screenshot({ path: testInfo.outputPath("desktop-panel.png") });
  await page.setViewportSize({ width: 320, height: 740 });
  const sheet = page.getByRole("dialog", { name: "Quick note", exact: true });
  await expect(sheet.getByRole("textbox")).toHaveValue(
    "A private draft about the sky",
  );
  await expect(
    sheet.getByRole("button", { name: "Save quick note" }),
  ).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("mobile-sheet.png") });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Quick note", exact: true }).click();
  await expect(sheet.getByRole("textbox")).toHaveValue(
    "A private draft about the sky",
  );
  await page.keyboard.press("Escape");
  await page.route("http://localhost:8080/courses", (route) =>
    route.fulfill({
      json: Array.from({ length: 30 }, (_, index) => ({
        ...courses[0],
        id: `course-${index}`,
        title: `Course ${index}`,
      })),
    }),
  );
  await page.goto("/courses");
  await expect(page.getByRole("article")).toHaveCount(30);
  await page.getByRole("main").evaluate((el) => {
    el.scrollTop = 600;
  });
  await expect
    .poll(() => page.getByRole("main").evaluate((el) => el.scrollTop))
    .toBe(600);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "More", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Courses", exact: true })
    .click();
  await expect
    .poll(() => page.getByRole("main").evaluate((el) => el.scrollTop))
    .toBe(600);
});

test("sidebar becomes five tabs with More, preserving route draft and scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route("http://localhost:8080/courses", (route) =>
    route.fulfill({ json: courses }),
  );
  await page.goto("/courses");
  await expect(
    page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Quick notes", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Your progress" }),
  ).toBeVisible();
  await page.getByRole("searchbox").fill("private draft");
  await page.setViewportSize({ width: 320, height: 740 });
  await expect(page.getByRole("searchbox")).toHaveValue("private draft");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link")).toHaveText([
    "Learn",
    "Courses",
    "Friends",
    "Notes",
    "More",
  ]);
  await nav.getByRole("link", { name: "More", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "More", exact: true }),
  ).toBeFocused();
  await page
    .getByRole("navigation", { name: "More destinations" })
    .getByRole("link", { name: "Credits", exact: true })
    .click();
  await expect(page).toHaveURL(/\/credits$/);
  await expect(
    nav.getByRole("link", { name: "More", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "More", exact: true }),
  ).toBeVisible();
  await page.goto("/unknown/private-topic?query=private");
  await expect(
    page.getByRole("heading", { name: "This page isn't available" }),
  ).toBeFocused();
  await page.getByRole("link", { name: "Back to Courses" }).click();
  await expect(page).toHaveURL(/\/courses$/);
});

test("desktop navigation groups learning and account links and shows compact progress widgets", async ({
  page,
}) => {
  await page.route("**/v1/gamification", (r) =>
    r.fulfill({
      json: {
        total_xp: 23,
        daily_xp: 23,
        daily_goal: 46,
        goal_options: [23, 46],
        goal_met: false,
        local_date: "2026-11-10",
        time_zone: "UTC",
      },
    }),
  );
  await page.route("**/v1/gamification/streak", (r) =>
    r.fulfill({ json: { current_days: 3, today_done: true } }),
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/courses");

  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(
    nav.getByRole("group", { name: "Learning" }).getByRole("link"),
  ).toHaveText([
    "Learn",
    "Courses",
    "Friends",
    "Leagues",
    "Quick notes",
    "Bookmarks",
  ]);
  await expect(
    nav.getByRole("group", { name: "Account" }).getByRole("link"),
  ).toHaveText(["Credits", "Profile", "Settings"]);
  await expect(nav.getByRole("separator")).toHaveCount(1);
  // Icons take the row's text colour, not a role colour.
  const learnLink = nav.getByRole("link", { name: "Learn", exact: true });
  await expect(learnLink.locator(".nav-icon")).toHaveCSS(
    "color",
    await learnLink.evaluate((n) => getComputedStyle(n).color),
  );

  // From 75rem the support rail is the one home for streak, XP and credits.
  const rail = page.getByRole("complementary", { name: "Your progress" });
  await expect(rail.getByRole("link", { name: "3 day streak" })).toBeVisible();
  await expect(rail.getByRole("link", { name: /Daily goal/ })).toContainText(
    "23 / 46",
  );
  await expect(rail.getByRole("link", { name: /credits$/ })).toBeVisible();
  const stats = rail;
  await expect(stats.getByText(/\$|€|£/)).toHaveCount(0);
});

for (const mode of ["light", "dark"] as const) {
  test(`focused player panel becomes sheet, preserving slide and keyboard recovery in ${mode}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await page.goto("/lesson/sky");
    await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Transcript", exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 320, height: 740 });
    const sheet = page.getByRole("dialog", { name: "Transcript", exact: true });
    await expect(sheet).toBeVisible();
    await expect(page.getByText("Slide 2 of 3", { exact: true })).toBeVisible();
    await sheet.getByRole("button", { name: "Close Transcript" }).focus();
    await page.keyboard.press("Tab");
    await expect(
      sheet.getByRole("button", { name: "Close Transcript" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet).not.toBeVisible();
    await expect(
      page.getByRole("button", { name: "Transcript", exact: true }),
    ).toBeFocused();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("link", { name: "Exit lesson" }).click();
    await expect(page).toHaveURL(/\/course\/astronomy$/);
    await page.route("**/v1/features", (route) =>
      route.fulfill({ json: { lesson_test_tracer_enabled: true } }),
    );
    await page.route("**/v1/lessons/sky/test", (route) =>
      route.fulfill({
        json: {
          session_id: "design-session",
          questions: [
            {
              question_id: "design-opaque-item",
              topic_id: "sky",
              prompt: "What shines at night?",
              choices: ["Stars", "Clouds"],
            },
          ],
          total_topics: 1,
        },
      }),
    );
    await page.goto("/lesson/sky/test");
    await expect(
      page.getByRole("heading", { name: "Lesson test" }),
    ).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  });
}

test("breakpoints and safe area reserve the full tab height at 200% text", async ({
  page,
}) => {
  await page.goto("/more");
  for (const [width, sidebar] of [
    [767, false],
    [768, true],
    [1199, true],
    [1200, true],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator(".sidebar")).toBeVisible({ visible: sidebar });
    // Stats stay reachable at every width: header below 75rem, support rail from it.
    await expect(
      page.getByRole("group", { name: "Your progress" }),
    ).toBeVisible();
    await expect(page.getByRole("complementary")).toHaveCount(
      width >= 1200 ? 1 : 0,
    );
  }
  await page.setViewportSize({ width: 320, height: 740 });
  // The responsive hook mounts mobile tabs on its media-query notification.
  // Wait for that committed layout before measuring both regions at 200% text.
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const main = await page.getByRole("main").boundingBox();
  const nav = await page
    .getByRole("navigation", { name: "Main" })
    .boundingBox();
  expect(main!.y + main!.height).toBeLessThanOrEqual(nav!.y);
  for (const link of await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link")
    .all()) {
    const box = await link.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
  }
});
