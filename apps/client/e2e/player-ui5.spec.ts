import type { Page } from "@playwright/test";
import { test, expect, resetTokens } from "./accounts-fixture";
import { apiBase } from "./servers";

resetTokens();
test.afterEach(() => resetTokens());

const sizes = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "phone", width: 390, height: 844 },
];

async function seed(
  page: Page,
  request: import("@playwright/test").APIRequestContext,
) {
  await page.goto("/profile");
  const tokens = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("duolify.native-store-fixture")!),
  );
  const seeded = await request.post(`${apiBase}/test/player/fixture`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  expect(seeded.status()).toBe(201);
  const { lesson_id } = await seeded.json();
  return lesson_id as string;
}

async function inViewport(page: Page, locator: ReturnType<Page["locator"]>) {
  const box = await locator.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
}

for (const size of sizes) {
  test.describe(`${size.name} ${size.width}x${size.height}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("focused shell keeps Exit, progress and the footer primary in view", async ({
      page,
      request,
    }) => {
      const lessonId = await seed(page, request);
      await page.goto(`/lesson/${lessonId}`);
      await expect(page.getByText("Slide 1 of 3")).toBeVisible();
      await expect(page.getByText("Course · Lesson")).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Exit lesson" }),
      ).toBeVisible();
      await expect(
        page.getByRole("progressbar", { name: "Lesson slides" }),
      ).toBeVisible();
      const next = page.getByRole("button", { name: "Next", exact: true });
      await inViewport(page, next);
      await expect(page.locator(".player .duo-button.primary")).toHaveCount(1);
      const tools = page.getByRole("group", { name: "Lesson tools" });
      for (const label of [
        "Captions",
        "Transcript",
        "Bookmark",
        "Ask tutor",
        "Quick note",
      ])
        await expect(
          tools.getByRole("button", { name: label, exact: true }),
        ).toBeVisible();
      await next.click();
      await expect(page.getByText("Slide 2 of 3")).toBeVisible();
      await inViewport(page, next);
      await next.click();
      const take = page.getByRole("link", { name: "Take lesson test" });
      await inViewport(page, take);
    });

    if (size.name === "phone") {
      test("keeps the icon toolbar on one row and opens secondary playback controls", async ({
        page,
        request,
      }) => {
        const lessonId = await seed(page, request);
        await page.goto(`/lesson/${lessonId}`);
        const tools = page.getByRole("group", { name: "Lesson tools" });
        const buttons = tools.getByRole("button");
        await expect(buttons).toHaveCount(5);
        const boxes = await Promise.all(
          (await buttons.all()).map((button) => button.boundingBox()),
        );
        for (const box of boxes) {
          expect(box!.width).toBeGreaterThanOrEqual(44);
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.y).toBe(boxes[0]!.y);
        }
        const more = page.getByRole("button", { name: "More controls" });
        const speed = page.getByRole("button", { name: "Speed 1x" });
        await expect(speed).toBeHidden();
        await more.click();
        await expect(speed).toBeVisible();
        await speed.click();
        await expect(
          page.getByRole("button", { name: "Speed 1.25x" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(more).toBeFocused();
        await expect(more).toHaveAttribute("aria-expanded", "false");
      });
    }

    test("bookmark toast sits above the sticky footer, never over controls", async ({
      page,
      request,
    }) => {
      const lessonId = await seed(page, request);
      await page.goto(`/lesson/${lessonId}`);
      await page.getByRole("button", { name: "Bookmark", exact: true }).click();
      const toast = page.getByTestId("toast");
      await expect(toast).toContainText("Slide bookmarked");
      const t = (await toast.boundingBox())!;
      const f = (await page.locator(".player-footer").boundingBox())!;
      expect(t.y + t.height).toBeLessThanOrEqual(f.y);
      const viewport = page.viewportSize()!;
      // size.toast-offset (96px) from the bottom edge.
      expect(viewport.height - (t.y + t.height)).toBeGreaterThanOrEqual(96 - 1);
    });

    for (const sheet of ["Transcript", "Ask tutor", "Quick note"]) {
      test(`${sheet} pauses playback`, async ({ page, request }) => {
        const lessonId = await seed(page, request);
        await page.goto(`/lesson/${lessonId}`);
        await expect(
          page.getByRole("button", { name: "Pause", exact: true }),
        ).toBeVisible();
        await page
          .getByRole("group", { name: "Lesson tools" })
          .getByRole("button", { name: sheet, exact: true })
          .click();
        await expect(page.locator(".player-play")).toHaveAttribute(
          "aria-label",
          "Play",
        );
        const panel = page.getByRole(
          size.name === "phone" ? "dialog" : "region",
          {
            name: sheet,
            exact: true,
          },
        );
        await expect(panel).toBeVisible();
        if (size.name === "phone") {
          await expect
            .poll(async () => {
              const box = await panel.boundingBox();
              return box && box.y + box.height;
            })
            .toBe(size.height);
        }
      });
    }
  });
}
