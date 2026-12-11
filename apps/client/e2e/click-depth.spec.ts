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

async function seed(page: Page, overrides: Record<string, unknown> = {}) {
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
  await json("**/v1/me", { ...learner, ...overrides });
  await json("**/v1/me/profile", {
    learner_id: learner.id,
    setup_completed: true,
    text_limit: 600,
    goal: "Learn the night sky",
    topic: "Astronomy",
    background: "",
    level: "beginner",
    daily_minutes: 10,
    daily_xp: 46,
    reminder_enabled: false,
    reminder_time: "",
    locale: "en",
    time_zone: "UTC",
  });
  let settings: Record<string, unknown> = {
    learner_id: learner.id,
    analytics_opt_out: true,
    appearance: "system",
    motion: "system",
    narration: true,
    narration_speed: 1,
    captions: true,
    text_size: 1,
    ui_sounds: false,
    haptics: "system",
    locale: "en",
    time_zone: "UTC",
    daily_minutes: null,
    daily_xp: null,
    reminder_enabled: null,
    reminder_time: "",
    fullscreen_on_rotate: true,
    autoplay: true,
    auto_send_after_dictation: true,
    single_key_shortcuts: true,
    ...overrides,
  };
  await page.route("**/v1/me/settings", (route) => {
    if (route.request().method() !== "GET")
      settings = { ...settings, ...route.request().postDataJSON()?.fields };
    return route.fulfill({ json: settings });
  });
  await json("**/v1/me/credits", wallet);
  const pricing = await page.request.get(`${apiBase}/v1/pricing`);
  await json("**/v1/pricing", await pricing.json());
  await json("**/v1/course-brief/config", {
    enabled: false,
    credits: null,
    pricing_version: "fixture",
  });
  await page.route("**/v1/me/guided-drafts/*", (route) =>
    route.fulfill({ status: 404, json: { error: "not_found" } }),
  );
  await json("**/v1/gamification", {
    total_xp: 23,
    daily_xp: 23,
    daily_goal: 46,
    goal_options: [23, 46],
    goal_met: false,
    local_date: "2026-11-10",
    time_zone: "UTC",
  });
  await json("**/v1/gamification/streak", {
    current_days: 3,
    longest_days: 5,
    today_done: true,
    local_date: "2026-11-10",
    time_zone: "UTC",
    as_of: "2026-11-10T08:00:00Z",
    rollover_pending: false,
    month: "2026-11",
    calendar: [],
    freezes: { held: 1, cap: 2, milestone_days: 7, next_milestone_in: 4 },
  });
  // The page adds a paging query, the shell does not.
  await page.route("**/v1/gamification/league**", (route) =>
    route.fulfill({
      json: {
        state: "active",
        week: { start: "2026-11-09", end: "2026-11-15", days_left: 5 },
        as_of: "2026-11-10T08:00:00Z",
        local_date: "2026-11-10",
        time_zone: "UTC",
        league: {
          name: "Dawn",
          tier: 1,
          members: 1,
          promotion_top: 1,
          demotion_from: 0,
        },
        self: { rank: 1, weekly_xp: 15, zone: "promotion" },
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
  await json("**/v1/friends", []);
  await json("**/v1/friends/requests", { incoming: [], outgoing: [] });
  await json("**/v1/notes", []);
  await json("**/v1/courses", { courses, active_course_id: courses[0].id });
  for (const course of courses) await json(`**/courses/${course.id}`, course);
  await json("**/v1/courses/*/tutor/thread", { thread: null, messages: [] });
  // No Cast roster: the tutor falls back to its single default persona.
  await page.route("**/v1/courses/*/tutor/personas*", (route) =>
    route.fulfill({ status: 404, json: { error: "not_found" } }),
  );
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
        await seed(page, clickCase.settings);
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
