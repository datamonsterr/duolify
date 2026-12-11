// Every main function is at most 4 clicks from Home (openspec ux-information-architecture).
// API-mocked, except the public price catalogue.
import { writeFileSync } from "node:fs";
import { courses } from "../src/mocks/handlers";
import { playerHTML, playerManifest } from "../src/mocks/player";
import { clickCases, maxClicks, measure } from "./click-depth";
import { expect, test, type Page } from "./native-store-fixture";
import { apiBase } from "./servers";

const viewports = [
  { name: "desktop-1440x900", width: 1440, height: 900, mobile: false },
  { name: "phone-390x844", width: 390, height: 844, mobile: true },
];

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
    resets_at: "2030-01-02T00:00:00Z",
    timezone: "UTC",
  },
  purchased: 120,
  subscription: 0,
  reserved: 0,
  recent_activity: [],
};

async function seed(page: Page) {
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "duolify.native-store-fixture",
      JSON.stringify({
        access_token: "depth-access",
        refresh_token: "depth-refresh",
        expires_in: 900,
      }),
    ),
  );
  const json = (pattern: string, body: unknown) =>
    page.route(pattern, (route) => route.fulfill({ json: body }));
  await json("**/v1/**", []);
  await json("**/v1/me", learner);
  let settings: Record<string, unknown> = { locale: "en", time_zone: "UTC" };
  await page.route("**/v1/me/settings", (route) => {
    if (route.request().method() !== "GET")
      settings = { ...settings, ...route.request().postDataJSON()?.fields };
    return route.fulfill({ json: settings });
  });
  await json("**/v1/me/credits", wallet);
  await page.route("**/v1/pricing", async (route) =>
    route.fulfill({
      response: await page.request.get(`${apiBase}/v1/pricing`),
    }),
  );
  await json("**/v1/gamification", { daily_xp: 23, daily_goal: 46 });
  await json("**/v1/gamification/streak", {
    current_days: 3,
    today_done: true,
    freezes: { held: 1, cap: 2 },
  });
  await json("**/v1/gamification/league", {
    state: "active",
    league: { name: "Dawn", tier: 1 },
    self: { rank: 3, weekly_xp: 15, zone: "promotion" },
  });
  await json("**/v1/friends", []);
  await json("**/v1/friends/requests", { incoming: [], outgoing: [] });
  await json("**/v1/notes", []);
  await json("**/v1/courses", { courses, active_course_id: courses[0].id });
  for (const course of courses) await json(`**/courses/${course.id}`, course);
  await json("**/v1/courses/*/tutor/thread", { thread: null, messages: [] });
  await json("**/v1/lessons/*/position", null);
  await json("**/v1/lessons/sky/manifest", playerManifest("sky"));
  await json("**/v1/lessons/sky/slides/*", { html: playerHTML });
}

for (const viewport of viewports) {
  test.describe(viewport.name, () => {
    test.use({
      viewport: { width: viewport.width, height: viewport.height },
    });
    const measured: Record<string, number> = {};

    for (const clickCase of clickCases) {
      test(`${clickCase.name} is at most ${maxClicks} clicks from Home`, async ({
        page,
      }, testInfo) => {
        await seed(page);
        const count = await measure(page, clickCase, viewport.mobile);
        measured[clickCase.name] = count;
        await testInfo.attach("click-depth.json", {
          body: JSON.stringify({
            function: clickCase.name,
            viewport: viewport.name,
            clicks: count,
          }),
          contentType: "application/json",
        });
        expect(
          count,
          `${clickCase.name} @ ${viewport.name}`,
        ).toBeLessThanOrEqual(maxClicks);
      });
    }

    // One table per viewport in test-results, for the before/after report.
    // eslint-disable-next-line no-empty-pattern
    test.afterAll(({}, testInfo) => {
      writeFileSync(
        `${testInfo.project.outputDir}/click-depth-${viewport.name}.json`,
        JSON.stringify(measured, null, 2) + "\n",
      );
    });
  });
}
