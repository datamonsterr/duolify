import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./accounts-fixture";
import { chooseCourseAction } from "./course-menu";
import { apiBase } from "./servers";

const variants = [
  { width: 1440, height: 900, scheme: "light", id: "desktop-light" },
  { width: 1440, height: 900, scheme: "dark", id: "desktop-dark" },
  { width: 390, height: 844, scheme: "light", id: "mobile-light" },
  { width: 390, height: 844, scheme: "dark", id: "mobile-dark" },
] as const;
const captureDir = process.env.UI10_CAPTURE_DIR;
const before = Boolean(captureDir) && process.env.UI10_CAPTURE_BEFORE === "1";
const date = "2026-12-08";
const calendar = Array.from({ length: 31 }, (_, i) => ({
  date: `2026-12-${String(i + 1).padStart(2, "0")}`,
  state: i < 6 ? "done" : i === 6 ? "frozen" : i === 7 ? "done" : "future",
}));
const me = { username: "ana", display_name: "Ana", avatar: { initial: "A" } };
const day = {
  local_date: date,
  time_zone: "UTC",
  done: true,
  protected: false,
};
const friends = ["Mina", "Khoa"].map((name, i) => ({
  id: `friend-${i}`,
  username: name.toLowerCase(),
  display_name: name,
  avatar: { initial: name[0] },
  since: "2026-11-01T00:00:00Z",
  friend_streak: {
    days: i === 0 ? 5 : 2,
    longest: 5,
    state: i === 0 ? "both_done" : "waiting_you",
    you: { ...day, done: i === 0 },
    friend: day,
  },
}));
const league = {
  state: "active",
  week: { start: "2026-12-07", end: "2026-12-13", days_left: 5 },
  league: { name: "Dawn", promotion_top: 2, demotion_from: 0, members: 5 },
  self: { rank: 3, weekly_xp: 15, zone: "stay" },
  rows: ["Mina", "Khoa", "Ana", "Linh", "Sam"].map((name, i) => ({
    rank: i + 1,
    display_name: i === 1 ? "" : name,
    username: name.toLowerCase(),
    weekly_xp: [42, 31, 15, 10, 10][i],
    tie: i > 2,
    self: i === 2,
    zone: i < 2 ? "promotion" : "stay",
  })),
  page: { offset: 0, total: 5, next_offset: null, prev_offset: null },
};

async function seedViews(page: Page) {
  await page.route("**/v1/gamification/streak**", (route) =>
    route.fulfill({
      json: {
        current_days: 8,
        longest_days: 14,
        today_done: true,
        time_zone: "UTC",
        local_date: date,
        month: "2026-12",
        calendar,
        freezes: { held: 1, cap: 2, milestone_days: 7, next_milestone_in: 6 },
      },
    }),
  );
  await page.route("**/v1/gamification/league**", (route) =>
    route.fulfill({ json: league }),
  );
  await page.route("**/v1/social/**", (route) => {
    const key = new URL(route.request().url()).pathname.split("/").pop();
    const responses = {
      identity: { username: me, rules: { min: 3, max: 20 } },
      friends: { friends },
      "friend-requests": { incoming: [], outgoing: [] },
      blocks: { blocks: [] },
      nudges: { nudges: [], unread: 0 },
    };
    return route.fulfill({
      json: responses[key as keyof typeof responses] ?? {},
    });
  });
  await page.route("**/v1/courses", (route) =>
    route.fulfill({
      json: {
        courses: [
          {
            id: "fixture-astronomy",
            title: "Astronomy basics",
            level_override: "beginner",
            units: [],
          },
          { id: "fixture-gardening", title: "Home gardening", units: [] },
        ],
      },
    }),
  );
  await page.route("**/v1/me/profile", (route) =>
    route.fulfill({
      json: {
        learner_id: "ui10-fixture",
        goal: "Explain the night sky to my kids",
        topic: "Astronomy",
        background: "No science background",
        level: "beginner",
        daily_minutes: 10,
        daily_xp: 20,
        locale: "en",
        time_zone: "UTC",
        setup_completed: true,
        text_limit: 2000,
      },
    }),
  );
}

for (const variant of captureDir
  ? variants
  : variants.slice(0, 1).concat(variants.slice(3))) {
  test.describe(variant.id, () => {
    test.use({
      viewport: { width: variant.width, height: variant.height },
      colorScheme: variant.scheme,
      reducedMotion: "reduce",
    });
    test.beforeEach(async ({ page }) => seedViews(page));

    async function capture(page: Page, scene: string) {
      if (captureDir) {
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.screenshot({
          path: join(captureDir, `${scene}--${variant.id}.png`),
          fullPage: true,
        });
      }
    }

    test("Streak calendar and freeze milestone", async ({ page }) => {
      await page.goto("/streak");
      const panel = page.getByRole("region", { name: "Your streak" });
      await expect(
        panel.getByRole("table", { name: "December 2026" }),
      ).toBeVisible();
      await capture(page, "s13-streak");
      if (before) return;
      await expect(panel.getByText("8 days", { exact: true })).toBeVisible();
      await expect(
        panel.getByText(/1 of 2 · applied automatically/),
      ).toBeVisible();
      await expect(panel.getByText(/14-day milestone/)).toBeVisible();
      await expect(panel.getByRole("cell", { name: "8 Done" })).toHaveAttribute(
        "aria-current",
        "date",
      );
      await expect(
        panel.getByRole("cell", { name: "7 Freeze covered" }),
      ).toBeVisible();
      await panel.getByRole("button", { name: "Show as list" }).click();
      await expect(
        panel.getByRole("list", { name: "December 2026" }),
      ).toContainText("Dec 7, 2026: Freeze covered");
    });

    test("Leagues ranks and promotion zone", async ({ page }) => {
      await page.goto("/leagues");
      const ranking = page.getByRole("table", { name: "Weekly XP ranking" });
      await expect(ranking).toBeVisible();
      await capture(page, "s13-leagues");
      if (before) return;
      await expect(
        ranking.getByRole("row").filter({ hasText: "42 XP" }),
      ).toContainText("Mina");
      await expect(
        ranking.getByRole("row").filter({ hasText: "31 XP" }),
      ).toContainText("khoa");
      await expect(
        ranking.getByText(/Promotion zone.*top 2 move up/i),
      ).toBeVisible();
      await expect(ranking.locator('tr[aria-current="true"]')).toContainText(
        "15 XP",
      );
    });

    test("Friends has unbroken tabs and one Add a friend action", async ({
      page,
    }) => {
      await page.goto("/friends");
      const tabs = page.getByRole("tablist", { name: "Friends sections" });
      await expect(tabs).toBeVisible();
      if (captureDir && variant.width === 1440)
        await page.getByRole("button", { name: "Open Mina" }).click();
      await capture(page, "s14-friends");
      if (before) return;
      const main = page.getByRole("main");
      await expect(
        main.getByRole("button", { name: "Add a friend" }),
      ).toHaveCount(1);
      await expect(main.locator("button.primary")).toHaveCount(1);
      for (const tab of await tabs.getByRole("tab").all()) {
        await expect(tab).toHaveCSS("white-space", "nowrap");
      }
      await tabs.getByRole("tab", { name: /Blocked/ }).click();
      await expect(page.getByRole("tabpanel")).toContainText("Blocked");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(variant.width);
    });

    test("Profile summary and edit sheet", async ({ page }) => {
      await page.goto("/profile");
      const trigger = page.getByRole("button", { name: "Update by chat" });
      await expect(trigger).toBeVisible();
      if (before) {
        await expect(
          page.locator('[data-script="profile.edit"]'),
        ).toBeVisible();
        await capture(page, "profile");
        await trigger.click();
        const edit = page.getByRole("dialog", {
          name: "Update profile by chat",
        });
        await expect(
          edit.locator('[data-script="onboarding.setup"]'),
        ).toBeVisible();
        await capture(page, "profile-edit");
        return;
      }
      const summary = page.getByRole("region", {
        name: "What helps your lessons",
      });
      await expect(
        summary
          .getByRole("definition")
          .filter({ hasText: "Explain the night sky to my kids" }),
      ).toBeVisible();
      await expect(
        summary.getByRole("definition").filter({ hasText: "Beginner" }),
      ).toBeVisible();
      await expect(
        summary.getByRole("definition").filter({ hasText: /10 min.*20 XP/ }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Astronomy basics" }),
      ).toBeVisible();
      await capture(page, "profile");
      await trigger.click();
      const sheet = page.getByRole("dialog", {
        name: "Update profile by chat",
      });
      await expect(sheet).toHaveAttribute("aria-modal", "true");
      await expect(
        sheet.getByRole("region", { name: "Live summary" }),
      ).toBeInViewport({ ratio: 1 });
      await expect(
        sheet.getByText("Save these?", { exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await capture(page, "profile-edit");
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    });

    test("Share course with radio cards and Copy link", async ({
      page,
      request,
      context,
    }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.goto("/profile");
      const token = await page.evaluate(
        () =>
          JSON.parse(sessionStorage.getItem("duolify.native-store-fixture")!)
            .access_token as string,
      );
      const seeded = await request.post(`${apiBase}/test/sharing/course`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { variant: "rich" },
      });
      expect(seeded.status()).toBe(201);
      const { course_id } = await seeded.json();
      await page.route(/\/v1\/(courses|features)(\/|$|\?)/, async (route) => {
        const original = route.request();
        const target = new URL(original.url());
        const headers = original.headers();
        delete headers.origin;
        target.host = new URL(apiBase).host;
        await route.fulfill({
          response: await request.fetch(target.href, {
            method: original.method(),
            headers,
            data: original.postData() ?? undefined,
          }),
        });
      });
      await page.goto(`/course/${course_id}`);
      await chooseCourseAction(page, "Share course");
      const share = page.getByRole("dialog", { name: "Share course" });
      await expect(share).toBeVisible();
      if (before) {
        await expect(
          share.getByText("Who can open this course?", { exact: true }).first(),
        ).toBeVisible();
        await capture(page, "e15-share");
        return;
      }
      await expect(share.getByRole("radio", { name: "Only me" })).toBeChecked();
      await share.getByRole("radio", { name: "Anyone with the link" }).check();
      await expect(
        share.getByRole("button", { name: "Copy link" }),
      ).toHaveCount(0);
      await share.getByRole("button", { name: "Save", exact: true }).click();
      await share.getByRole("button", { name: "Copy link" }).click();
      await expect(share.getByText("Link copied")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
        /\/c\/[A-Za-z0-9_-]{20,}$/,
      );
      await capture(page, "e15-share");
    });
  });
}
