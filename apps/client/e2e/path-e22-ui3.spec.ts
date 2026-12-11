import { test, expect } from "./accounts-fixture";
import {
  chooseCourseAction,
  courseMenuTrigger,
  openCourseMenu,
} from "./course-menu";
import type { Page } from "@playwright/test";

const course = "c3333333-3333-4333-8333-333333333333";
const lessons = [
  ["a1111111-1111-4111-8111-111111111111", "A map of the night", "done"],
  ["a2222222-2222-4222-8222-222222222222", "Why the sky changes", "done"],
  ["a3333333-3333-4333-8333-333333333333", "Following a star", "current"],
  ["a4444444-4444-4444-8444-444444444444", "Reading the seasons", "locked"],
] as const;

async function mountPath(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/v1/features", (r) =>
    r.fulfill({ json: { lesson_test_tracer_enabled: true } }),
  );
  await page.route(`**/v1/courses/${course}`, (r) =>
    r.fulfill({
      json: {
        id: course,
        title: "Astronomy basics",
        description: "Look up and learn the sky.",
        units: [
          {
            id: "u1",
            title: "Finding your bearings",
            lessons: lessons.map(([id, title, state]) => ({
              id,
              title,
              goal: "g",
              state,
            })),
          },
        ],
      },
    }),
  );
  await page.goto(`/course/${course}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Astronomy basics",
  );
}

for (const [name, size] of [
  ["desktop 1440", { width: 1440, height: 900 }],
  ["phone 390", { width: 390, height: 844 }],
  ["phone 360", { width: 360, height: 844 }],
] as const) {
  test(`E22 UI-3 the current node is the only primary above the fold at ${name}`, async ({
    page,
  }) => {
    await mountPath(page, size);
    const primaries = page.locator(
      "main .duo-button.primary, main .btn:not(.sec):not(.vio), main .node.current",
    );
    await expect(primaries).toHaveCount(1);
    await expect(page.locator("main .node.current")).toBeInViewport();
    // Moved actions are not on the page until the overflow menu opens.
    for (const label of [
      "Share course",
      "Preview publication draft",
      "Download library",
    ])
      await expect(page.getByRole("button", { name: label })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Ask the tutor" }),
    ).toBeVisible();
    // Unit banner: eyebrow with progress, and the Steer and Outline chips.
    await expect(page.getByText("Unit 1 · 2 of 4 complete")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Steer course" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Outline" })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    for (const target of await page
      .locator(".course-head button, .unit-chips button, main a.node")
      .all()) {
      const bounds = await target.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
    }
    // The locked node is not focusable and states its state in text.
    await expect(page.getByText("Locked", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("img", { name: /Reading the seasons, locked/ }),
    ).not.toBeFocused();
  });
}

test("E22 UI-3 course menu keyboard flow and every moved action within two interactions", async ({
  page,
}) => {
  await mountPath(page, { width: 1440, height: 900 });
  const trigger = courseMenuTrigger(page);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Course actions" });
  await expect(menu).toBeVisible();
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(4);
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(items.nth(3)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();

  await chooseCourseAction(page, "Share course");
  await expect(
    page.getByRole("dialog", { name: "Share course" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();

  await chooseCourseAction(page, "Preview publication draft");
  await expect(
    page.getByRole("dialog", { name: "Preview publication draft" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  const cast = (await openCourseMenu(page)).getByRole("menuitem", {
    name: "Course Cast",
  });
  await expect(cast).toHaveAttribute("href", `/courses/${course}/cast`);
});

test("E22 UI-3 a disabled menu item shows its reason", async ({
  page,
  context,
}) => {
  await mountPath(page, { width: 390, height: 844 });
  await context.setOffline(true);
  const menu = await openCourseMenu(page);
  // Phone: the menu is a bottom sheet, same four actions.
  await expect(
    page.getByRole("dialog", { name: "Course actions" }),
  ).toBeVisible();
  const download = menu.getByRole("menuitem", { name: /Download library/ });
  await expect(download).toHaveAttribute("aria-disabled", "true");
  await expect(
    menu.getByText("You are offline. Connect to download."),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(courseMenuTrigger(page)).toBeFocused();
});

test("E22 UI-3 Steer opens from the unit banner chip and returns focus to it", async ({
  page,
}) => {
  await mountPath(page, { width: 1440, height: 900 });
  const chip = page.getByRole("button", { name: "Steer course" });
  await chip.click();
  await expect(
    page.getByRole("heading", { name: "Steer your course" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chip).toBeFocused();
});
