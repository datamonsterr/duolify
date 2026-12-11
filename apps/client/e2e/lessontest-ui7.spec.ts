import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "./accounts-fixture";

// The old forms stay one release behind the `rest` flag; this spec covers them.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("duolify.guided.rest", "off"),
  );
});

const lessonId = "ui7lesson";
const question = (id: string, topic: string, variant = false) => ({
  question_id: id,
  topic_id: topic,
  prompt: variant ? "Retry: why do stars drift?" : `Question ${id}?`,
  choices: ["Right", "Wrong", "Other"],
  ...(variant ? { is_variant: true, variant_of: "a" } : {}),
});

async function mockLessonTest(page: import("@playwright/test").Page) {
  await page.route("**/v1/features", (route) =>
    route.fulfill({ json: { lesson_test_tracer_enabled: true } }),
  );
  await page.route(`**/v1/lessons/${lessonId}/test`, (route) =>
    route.fulfill({
      json: {
        questions: [question("a", "t1"), question("b", "t2")],
        total_topics: 2,
        resolved_topics: 0,
      },
    }),
  );
  const answers: Record<string, object> = {
    a: {
      correct: false,
      answer_index: 0,
      explanation: "Earth turns once a day, so the stars seem to drift.",
      resolved_topics: 0,
      total_topics: 2,
      retry_queue_count: 1,
      passed: false,
      retry_variant: question("a2", "t1", true),
    },
    b: {
      correct: true,
      answer_index: 0,
      explanation: "Correct! Right.",
      resolved_topics: 1,
      total_topics: 2,
      retry_queue_count: 1,
      passed: false,
    },
    a2: {
      correct: true,
      answer_index: 0,
      explanation: "Correct! Right.",
      resolved_topics: 2,
      total_topics: 2,
      retry_queue_count: 0,
      passed: true,
      next_lesson_id: "next1",
      next_lesson_status: "ready_to_generate",
    },
  };
  await page.route(`**/v1/lessons/${lessonId}/test/answer`, (route) => {
    const body = route.request().postDataJSON() as { question_id: string };
    return route.fulfill({ json: answers[body.question_id] });
  });
  await page.route(`**/v1/gamification/lessons/${lessonId}`, (route) =>
    route.fulfill({ json: { xp: 15, perfect: false } }),
  );
  await page.route("**/v1/gamification/streak*", (route) =>
    route.fulfill({
      json: { current_days: 8, today_done: true, calendar: [] },
    }),
  );
  await page.route("**/v1/gamification", (route) =>
    route.fulfill({
      json: {
        total_xp: 15,
        daily_xp: 25,
        daily_goal: 20,
        goal_options: [10, 20],
        goal_met: true,
        local_date: "2026-12-01",
        time_zone: "UTC",
      },
    }),
  );
}

async function choose(page: import("@playwright/test").Page, name: string) {
  const radio = page.getByLabel(name, { exact: true });
  await radio.click();
  await expect(radio).toBeChecked();
  await page.getByRole("button", { name: "Check", exact: true }).click();
}

const variants = [
  {
    name: "desktop light",
    viewport: { width: 1280, height: 900 },
    dark: false,
  },
  {
    name: "desktop dark",
    viewport: { width: 1440, height: 900 },
    dark: true,
  },
  { name: "phone dark", viewport: { width: 390, height: 844 }, dark: true },
];

for (const v of variants) {
  test(`UI-7 teaching feedback and finish, ${v.name}`, async ({ page }) => {
    await page.setViewportSize(v.viewport);
    await page.emulateMedia({
      colorScheme: v.dark ? "dark" : "light",
      reducedMotion: "reduce",
    });
    await mockLessonTest(page);
    await page.goto(`/lesson/${lessonId}/test`);

    // Plain progress copy, no pills.
    await expect(page.getByText("Question 1 of 2")).toBeVisible();
    await expect(page.getByText(/Resolved \d+ of/)).toHaveCount(0);
    await expect(page.getByText(/Retry queue/)).toHaveCount(0);

    // Wrong answer: danger banner with icon and title, green Continue.
    await choose(page, "Wrong");
    const banner = page.getByRole("status").filter({
      hasText: "Not quite — here's why",
    });
    await expect(banner).toBeVisible();
    await expect(banner.locator('[data-icon="warning"]')).toHaveCount(1);
    await expect(page.getByText("You'll see this idea again")).toBeVisible();
    const cont = page.getByRole("button", { name: "Continue", exact: true });
    const filled = await page.evaluate(() => {
      const probe = document.createElement("i");
      const read = (token: string) => {
        probe.style.backgroundColor = `var(${token})`;
        document.body.append(probe);
        const value = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return value;
      };
      const danger = read("--danger");
      const primary = read("--primary");
      return {
        primary,
        danger,
        buttons: [...document.querySelectorAll("button")].map(
          (b) => getComputedStyle(b).backgroundColor,
        ),
      };
    });
    expect(filled.buttons).not.toContain(filled.danger);
    expect(filled.buttons).not.toContain("rgb(198, 40, 40)");
    await expect(cont).toHaveCSS("background-color", filled.primary);
    await cont.click();

    // Second idea correct, then the retry variant resolves the first.
    await expect(page.getByText("Question 2 of 3")).toBeVisible();
    await choose(page, "Right");
    await expect(
      page.getByRole("status").filter({ hasText: "Correct!" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByText("Question 3 of 3")).toBeVisible();
    await choose(page, "Right");
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    // Finish: brand line, N3 tiles, one green Continue.
    const finish = page.getByRole("heading", { name: "One idea clearer." });
    await expect(finish).toBeVisible();
    const tiles = page.locator("[data-stat-tile]");
    await expect(tiles).toHaveCount(3);
    await expect(tiles.nth(0)).toContainText("+15 XP");
    await expect(tiles.nth(1)).toContainText("8 days");
    await expect(tiles.nth(2)).toContainText("2 / 2");
    await expect(page.getByText("25 / 20 XP today")).toBeVisible();
    await expect(
      page.getByText("Next lesson: preparing", { exact: true }),
    ).toBeVisible();
    await expect(page.locator('[data-action-level="primary"]')).toHaveCount(1);
    await expect(
      page.getByRole("link", { name: "Continue", exact: true }),
    ).toHaveCSS("background-color", filled.primary);
    const back = page.getByRole("link", { name: "Back to learn path" });
    await expect(back).toBeVisible();
    const finishColors = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--text)";
      probe.style.backgroundColor = "var(--surface)";
      document.body.append(probe);
      const style = getComputedStyle(probe);
      const colors = { text: style.color, surface: style.backgroundColor };
      probe.remove();
      return colors;
    });
    await expect(finish).toHaveCSS("color", finishColors.text);
    await expect(back).toHaveCSS("background-color", finishColors.surface);
    await expect(page.locator('[data-motion="static"]')).toHaveCount(1);

    if (v.viewport.width < 600) {
      // Phone: equal tiles on one row, Continue above the fold, goal figures on the label row.
      const boxes = await tiles.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height), y: r.y };
        }),
      );
      expect(new Set(boxes.map((b) => b.w)).size).toBe(1);
      expect(new Set(boxes.map((b) => b.h)).size).toBe(1);
      expect(new Set(boxes.map((b) => b.y)).size).toBe(1);
      const cont = await page
        .getByRole("link", { name: "Continue", exact: true })
        .boundingBox();
      expect(cont!.y + cont!.height).toBeLessThanOrEqual(v.viewport.height);
    }
    const label = await page.getByText("Daily goal met").boundingBox();
    const figures = await page.getByText("25 / 20 XP today").boundingBox();
    expect(Math.abs(label!.y - figures!.y)).toBeLessThan(label!.height);
    expect(figures!.x).toBeGreaterThan(label!.x + label!.width);

    // B2: the heading and actions are readable in both modes.
    const results = await new AxeBuilder({ page })
      .withRules(["color-contrast"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}

test("UI-7 keyboard: focus follows the learner from Check to Continue, the next question and the finish heading", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockLessonTest(page);
  await page.goto(`/lesson/${lessonId}/test`);
  await expect(page.getByText("Question 1 of 2")).toBeVisible();

  // Wrong answer by keyboard only: 2 then Enter. Focus lands on Continue, not on body.
  await page.keyboard.press("2");
  await expect(page.getByLabel("Wrong", { exact: true })).toBeChecked();
  await page.keyboard.press("Enter");
  const cont = page.getByRole("button", { name: "Continue", exact: true });
  await expect(cont).toBeFocused();
  // The verdict is spoken by an always-mounted polite node that holds no controls.
  const live = page.locator('[aria-live="polite"]').first();
  await expect(live).toContainText("Not quite — here's why");
  expect(await live.locator("button, a").count()).toBe(0);

  // Enter on the focused Continue moves on and focuses the next question heading.
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: "Question b?" }),
  ).toBeFocused();
  await page.keyboard.press("1");
  await expect(page.getByLabel("Right", { exact: true })).toBeChecked();
  await page.keyboard.press("Enter");
  await expect(cont).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: /Retry: why/ }),
  ).toBeFocused();
  await page.keyboard.press("1");
  await expect(page.getByLabel("Right", { exact: true })).toBeChecked();
  await page.keyboard.press("Enter");
  await expect(cont).toBeFocused();
  await page.keyboard.press("Enter");

  // Completion focuses the finish h1.
  const finish = page.getByRole("heading", {
    level: 1,
    name: "One idea clearer.",
  });
  await expect(finish).toBeFocused();
  await expect(finish).toHaveAttribute("tabindex", "-1");
});

test("UI-7 Enter on Exit test and on the recap button keeps its own meaning", async ({
  page,
}) => {
  await mockLessonTest(page);
  await page.route(`**/v1/lessons/${lessonId}/test/answer`, (route) =>
    route.fulfill({
      json: {
        correct: false,
        explanation: "Because.",
        resolved_topics: 0,
        total_topics: 2,
        retry_queue_count: 0,
        passed: false,
        offer_recap: true,
        recap_slides: [
          {
            slide_id: "s1",
            html: "<p>Recap body</p>",
            duration_ms: 1,
            topic_ids: ["t1"],
          },
        ],
      },
    }),
  );
  await page.goto(`/lesson/${lessonId}/test`);
  await choose(page, "Wrong");
  const recap = page.getByRole("button", { name: "Review topic recap" });
  await expect(recap).toBeVisible();
  await recap.focus();
  await page.keyboard.press("Enter");
  // The recap opens; the hotkey did not also Continue past the question.
  await expect(page.getByText("Recap body")).toBeVisible();
  await page.getByRole("button", { name: "Return to test" }).click();
  await expect(page.getByText("Question 2 of 2")).toBeVisible();
  await page.getByRole("link", { name: "Exit test" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/course\//);
});
