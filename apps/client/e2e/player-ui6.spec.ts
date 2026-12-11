import type { Page } from "@playwright/test";
import { test, expect, resetTokens } from "./accounts-fixture";
import { apiBase } from "./servers";

resetTokens();
test.afterEach(() => resetTokens());

async function openLesson(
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
  const { lesson_id } = await seeded.json();
  await page.goto(`/lesson/${lesson_id}`);
  await expect(page.getByText("Slide 1 of 3")).toBeVisible();
}
const tool = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "Lesson tools" })
    .getByRole("button", { name, exact: true });

/** WCAG contrast ratio of an element's text against its own effective background. */
async function contrast(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const parse = (v: string) =>
        (v.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number);
      const lum = ([r, g, b]: number[]) => {
        const f = (c: number) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      let node: Element | null = el;
      let bg = [0, 0, 0, 0];
      while (node) {
        bg = parse(getComputedStyle(node).backgroundColor);
        if (bg.length < 4 || bg[3] > 0) break;
        node = node.parentElement;
      }
      const fg = parse(getComputedStyle(el).color);
      const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    });
}

for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe(`${size.width}px dark`, () => {
    test.use({ viewport: size, colorScheme: "dark" });

    test("Quick note sheet is readable in dark and has one primary", async ({
      page,
      request,
    }) => {
      await openLesson(page, request);
      await tool(page, "Quick note").click();
      const sheet = page.getByRole(size.width < 1200 ? "dialog" : "region", {
        name: "Quick note",
      });
      await expect(sheet.getByLabel("Your note")).toBeVisible();
      await expect(
        sheet.getByText(/AI enriches typed notes automatically · 2 credits/),
      ).toBeVisible();
      await expect(
        sheet.getByRole("button", { name: "Save quick note" }),
      ).toBeVisible();
      for (const selector of [
        ".quick-note-chip",
        ".quick-note-field textarea",
        ".quick-note-enrichment",
        ".quick-note-help",
      ])
        expect(await contrast(page, selector), selector).toBeGreaterThanOrEqual(
          4.5,
        );
      await page.screenshot({
        path: test.info().outputPath("quick-note-dark.png"),
      });
    });

    test("Ask tutor sheet: info-tone pause note, slide chip, segmented reply length, no identifiers", async ({
      page,
      request,
    }) => {
      await openLesson(page, request);
      await tool(page, "Ask tutor").click();
      const sheet = page.getByRole(size.width < 1200 ? "dialog" : "region", {
        name: "Ask tutor",
      });
      await expect(
        sheet.getByText("Paused while a panel is open"),
      ).toBeVisible();
      await expect(sheet.getByText(/^Slide 1 · /)).toBeVisible();
      await expect(
        sheet.getByRole("group", { name: "Reply length" }),
      ).toBeVisible();
      const send = sheet.getByRole("button", { name: "Send" });
      await expect(send).toBeVisible();
      if (size.width < 1200) await expect(send).toBeInViewport({ ratio: 1 });
      const text = await sheet.innerText();
      expect(text).not.toMatch(
        /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|provisional|\bv\d+\b|version id|character_version/i,
      );
      await expect(
        sheet.getByRole("button", { name: "Close Ask tutor" }),
      ).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath("ask-tutor-dark.png"),
      });
    });
  });
}
