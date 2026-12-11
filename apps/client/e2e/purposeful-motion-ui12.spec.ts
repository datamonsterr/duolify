import { expect, test } from "./accounts-fixture";
import { apiBase } from "./servers";
import type { Page } from "@playwright/test";

const courseId = "c1111111-1111-4111-8111-111111111111";
const lessonId = "motion-lesson";
const nextId = "motion-next";
const path = `/course/${courseId}`;
const question = (id: string) => ({
  question_id: id,
  topic_id: id,
  prompt: `Question ${id}?`,
  choices: ["Right", "Wrong"],
});

async function mockCompletion(page: Page) {
  let completed = false;
  await page.route(`**/v1/courses/${courseId}`, (route) =>
    route.fulfill({
      json: {
        id: courseId,
        title: "Night sky",
        units: [
          {
            title: "Stars",
            lessons: [
              {
                id: lessonId,
                title: "Altitude",
                state: completed ? "done" : "current",
              },
              {
                id: nextId,
                title: "Rotation",
                state: completed ? "current" : "locked",
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route(`**/v1/lessons/${lessonId}/test`, (route) =>
    route.fulfill({
      json: {
        course_id: courseId,
        questions: [question("a"), question("b")],
        total_topics: 2,
      },
    }),
  );
  await page.route(`**/v1/lessons/${lessonId}/test/answer`, (route) => {
    const last = route.request().postDataJSON().question_id === "b";
    completed ||= last;
    return route.fulfill({
      json: {
        correct: true,
        explanation: "Correct.",
        resolved_topics: last ? 2 : 1,
        total_topics: 2,
        retry_queue_count: 0,
        passed: last,
        ...(last
          ? { next_lesson_id: nextId, next_lesson_status: "current" }
          : {}),
      },
    });
  });
  await page.route(`**/v1/gamification/lessons/${lessonId}`, (route) =>
    route.fulfill({ json: { xp: 15, perfect: false } }),
  );
  await page.route("**/v1/gamification/streak*", (route) =>
    route.fulfill({
      json: {
        current_days: 8,
        longest_days: 8,
        today_done: true,
        local_date: "2026-12-11",
        time_zone: "UTC",
        as_of: "2026-12-11T00:00:00Z",
        rollover_pending: false,
        month: "2026-12",
        calendar: [],
      },
    }),
  );
  await page.route("**/v1/gamification", (route) =>
    route.fulfill({
      json: {
        total_xp: 15,
        daily_xp: 15,
        daily_goal: 20,
        goal_met: false,
        goal_options: [20],
        local_date: "2026-12-11",
        time_zone: "UTC",
      },
    }),
  );
}

type Motion = {
  target: string;
  excluded: boolean;
  properties: string[];
  duration: number;
  iterations: number;
};
declare global {
  interface Window {
    ui12Motion: Motion[];
  }
}

async function recordMotion(page: Page) {
  await page.addInitScript(() => {
    window.ui12Motion = [];
    const record = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      for (const animation of event.target.getAnimations()) {
        if (!(animation.effect instanceof KeyframeEffect)) continue;
        const { duration, iterations } = animation.effect.getComputedTiming();
        const properties = [
          ...new Set(animation.effect.getKeyframes().flatMap(Object.keys)),
        ].filter(
          (name) =>
            !["offset", "computedOffset", "easing", "composite"].includes(name),
        );
        window.ui12Motion.push({
          target: event.target.getAttribute("class") ?? "",
          excluded: Boolean(
            event.target.closest(
              "nav, [role=tab], [role=tablist], [role=menu], ul, ol, [role=list], table, [data-testid=shortcut-help]",
            ),
          ),
          properties,
          duration: Number(duration),
          iterations,
        });
      }
    };
    document.addEventListener("animationstart", record, true);
    document.addEventListener("transitionrun", record, true);
  });
}

async function answer(page: Page, id: string) {
  await expect(
    page.getByRole("heading", { name: `Question ${id}?` }),
  ).toBeVisible();
  await page.getByLabel("Right", { exact: true }).check();
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(page.locator(".lt-feedback")).toHaveAttribute(
    "data-feedback",
    "success",
  );
}

const testFill = (page: Page) =>
  page
    .getByRole("progressbar", { name: "Test progress" })
    .locator(":scope > *");

for (const source of ["system", "learner"] as const) {
  test(`${source} reduced motion shows the final lesson and path states`, async ({
    page,
  }) => {
    await recordMotion(page);
    await mockCompletion(page);
    await page.emulateMedia({
      reducedMotion: source === "system" ? "reduce" : "no-preference",
    });
    if (source === "learner") {
      await page.goto("/settings/appearance");
      await page
        .getByRole("checkbox", { name: "Reduce motion", exact: true })
        .check();
      await expect(page.locator("html")).toHaveAttribute(
        "data-motion",
        "reduce",
      );
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    }
    await page.goto(`/lesson/${lessonId}/test`);
    await expect(page.locator("html")).toHaveAttribute("data-motion", "reduce");
    await answer(page, "a");
    await expect(testFill(page)).toHaveCSS(
      "transform",
      "matrix(0.5, 0, 0, 1, 0, 0)",
    );
    await expect(page.locator(".lt-feedback")).toHaveCSS("opacity", "1");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await answer(page, "b");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.locator("[data-medallion]")).toHaveCSS(
      "transform",
      "none",
    );
    await expect(page.locator('[data-stat-tile="xp"]')).toContainText("+15 XP");
    await expect(page.locator('[data-stat-tile="streak"]')).toContainText(
      "8 days",
    );
    await page.getByRole("link", { name: "Back to learn path" }).click();
    await expect(
      page.getByRole("link", { name: /Altitude.*Review/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /Start lesson.*Rotation/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Steer course" }).click();
    await expect(page.locator(".guided-sheet.modal[open]")).toHaveCSS(
      "opacity",
      "1",
    );
    await page.keyboard.press("Escape");
    await expect(page.locator(".guided-sheet.modal[open]")).toHaveCount(0);
    expect(await page.evaluate(() => window.ui12Motion)).toEqual([]);
  });
}

test("only the approved lesson and path surfaces move, with bounded transform and opacity", async ({
  page,
}) => {
  await recordMotion(page);
  await mockCompletion(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/lesson/${lessonId}/test`);
  const seen = () => page.evaluate(() => window.ui12Motion);
  await answer(page, "a");
  await expect
    .poll(async () => (await seen()).map((motion) => motion.target))
    .toEqual(
      expect.arrayContaining([
        expect.stringContaining("lt-feedback"),
        expect.stringContaining("progress-fill"),
      ]),
    );
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await answer(page, "b");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect
    .poll(async () => (await seen()).map((motion) => motion.target))
    .toEqual(
      expect.arrayContaining([
        expect.stringContaining("lt-medallion"),
        expect.stringContaining("lt-xp-count"),
      ]),
    );
  await expect(page.locator('[data-stat-tile="xp"]')).toContainText("+15 XP");
  await page.getByRole("link", { name: "Back to learn path" }).click();
  await expect
    .poll(async () => (await seen()).map((motion) => motion.target))
    .toEqual(
      expect.arrayContaining([
        expect.stringContaining("node done"),
        expect.stringContaining("node current"),
      ]),
    );
  await page.getByRole("button", { name: "Steer course" }).click();
  const sheet = page.locator(".guided-sheet.modal");
  await expect(sheet).toBeVisible();
  const sheetDurations = async () =>
    (await seen())
      .filter((motion) => motion.target.includes("guided-sheet"))
      .map((motion) => motion.duration);
  await expect.poll(sheetDurations).toContain(240);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect.poll(sheetDurations).toContain(140);

  expect((await seen()).filter((motion) => motion.excluded)).toEqual([]);
  expect(
    await page.evaluate(() =>
      window.ui12Motion.filter(
        ({ target, duration, iterations, properties }) =>
          /^(?:lt-feedback|lt-medallion|lt-xp-count|progress-fill|guided-sheet modal|node (?:done|current)|path-start)\b/.test(
            target,
          ) &&
          (duration > 420 ||
            iterations !== 1 ||
            properties.some(
              (name) => !["transform", "opacity"].includes(name),
            )),
      ),
    ),
  ).toEqual([]);
});

test("the desktop share dialog enters and exits without animating its course menu", async ({
  page,
}) => {
  await recordMotion(page);
  await mockCompletion(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(path);
  await page.getByRole("button", { name: "Course actions" }).click();
  await page.getByRole("menuitem", { name: "Share course" }).click();
  const dialog = page.getByRole("dialog", { name: "Share course" });
  await expect(dialog).toBeVisible();
  const getMotions = () => page.evaluate(() => window.ui12Motion);
  const durations = async () =>
    (await getMotions())
      .filter((motion) => motion.target.includes("sharing-sheet"))
      .map((motion) => motion.duration);
  await expect.poll(durations).toContain(240);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect.poll(durations).toContain(140);
  expect(
    (await getMotions()).filter(
      (motion) => motion.excluded || motion.target.startsWith("node "),
    ),
  ).toEqual([]);
});

test("the focused player scales slide progress and animates its tablet sheets", async ({
  page,
  request,
}) => {
  await recordMotion(page);
  await page.setViewportSize({ width: 900, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/profile");
  const tokens = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("duolify.native-store-fixture")!),
  );
  const fixture = await request.post(`${apiBase}/test/player/fixture`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  expect(fixture.status()).toBe(201);
  const { lesson_id } = await fixture.json();
  await page.goto(`/lesson/${lesson_id}`);

  const progress = page.getByRole("progressbar", { name: "Lesson slides" });
  const fill = progress.locator(":scope > *");
  await expect(fill).toHaveCSS("transform", "matrix(0.333333, 0, 0, 1, 0, 0)");
  await page.evaluate(() => (window.ui12Motion.length = 0));
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(progress).toHaveAttribute("aria-valuenow", "2");
  await expect(fill).toHaveCSS("transform", "matrix(0.666667, 0, 0, 1, 0, 0)");
  const seen = () => page.evaluate(() => window.ui12Motion);
  expect(await seen()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        target: "progress-fill",
        duration: 240,
        properties: ["transform"],
        iterations: 1,
      }),
    ]),
  );

  const durations = async () =>
    (await seen())
      .filter(({ target }) => target.includes("adaptive-panel"))
      .map(({ duration }) => duration);
  for (const title of ["Transcript", "Ask tutor", "Quick note"]) {
    await page.evaluate(() => (window.ui12Motion.length = 0));
    const trigger = page
      .getByRole("group", { name: "Lesson tools" })
      .getByRole("button", { name: title, exact: true });
    await trigger.click();
    const panel = page.getByRole("dialog", { name: title, exact: true });
    await expect(panel).toHaveCSS("--sheet-offset", "translateY(100%)");
    await expect.poll(durations).toContain(240);

    if (title === "Quick note") {
      await panel
        .getByRole("textbox", { name: "Your note" })
        .fill("Rotation changes the view.");
      await panel.getByRole("button", { name: "Save quick note" }).click();
      await panel.getByRole("button", { name: "Back to lesson" }).click();
    } else if (title === "Ask tutor") {
      await panel.getByRole("button", { name: "Close Ask tutor" }).click();
    } else {
      await page.keyboard.press("Escape");
    }

    await expect(panel).toBeHidden();
    await expect.poll(durations).toContain(140);
    await expect(trigger).toBeFocused();
  }
});

test("Streak shows the daily goal fill immediately with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockCompletion(page);
  await page.goto("/streak");
  await expect(
    page.getByRole("heading", { name: "Streak", exact: true }),
  ).toBeVisible();
  const progress = page.getByRole("progressbar", { name: "Daily XP goal" });
  await expect(progress).toHaveAttribute("aria-valuenow", "15");
  const fill = progress.locator(":scope > *");
  await expect(fill).toHaveCSS("transform", "matrix(0.75, 0, 0, 1, 0, 0)");
  await expect(fill).toHaveCSS("transition-duration", "0s");
});
