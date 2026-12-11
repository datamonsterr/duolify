import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let base: string;
test.beforeAll(async () => {
  server = await createServer({
    server: { port: 0, strictPort: false, host: "127.0.0.1", hmr: false },
  });
  await server.listen();
  base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => {
  await server?.close();
});

test("builder_desktop_alignment", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto(`${base}e2e/builder-layout.html`);
  await expect(page.getByRole("heading", { name: "New course" })).toBeVisible();
  const geometry = await page.locator(".builder-thread").evaluate((thread) => {
    const row = thread.querySelector(".builder-turn")!;
    const bubble = row.querySelector(".builder-bubble")!;
    const block = row.querySelector(".builder-blocks")!;
    return {
      max: getComputedStyle(thread).maxWidth,
      width: thread.getBoundingClientRect().width,
      avatar: row.querySelector(".builder-avatar")!.getBoundingClientRect()
        .width,
      gap: getComputedStyle(row).columnGap,
      turnGap: getComputedStyle(thread).gap,
      blockGap: getComputedStyle(row.querySelector(".builder-turn-content")!)
        .gap,
      blockMax: getComputedStyle(block).maxWidth,
      bubbleLeft: bubble.getBoundingClientRect().left,
      blockLeft: block.getBoundingClientRect().left,
    };
  });
  expect(geometry).toEqual({
    max: "760px",
    width: 760,
    avatar: 36,
    gap: "12px",
    turnGap: "16px",
    blockGap: "8px",
    blockMax: "620px",
    bubbleLeft: geometry.blockLeft,
    blockLeft: geometry.blockLeft,
  });
  const panel = page.getByRole("button", {
    name: "Checkpoints 2/10",
    exact: true,
  });
  await panel.click();
  await expect(panel).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Collapse side panel" }).click();
  await expect(
    page.getByRole("button", { name: "Open preview", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Open preview", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Preview Draft", exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await page.evaluate(() => {
    document.documentElement.dir = "rtl";
    document.documentElement.dataset.theme = "dark";
  });
  expect(
    await page.locator("body").evaluate((el) => el.scrollWidth <= innerWidth),
  ).toBe(true);
  const edges = await page
    .locator(".builder-turn")
    .first()
    .evaluate((el) => [
      el.querySelector(".builder-bubble")!.getBoundingClientRect().right,
      el.querySelector(".builder-blocks")!.getBoundingClientRect().right,
    ]);
  expect(edges[0]).toBe(edges[1]);
});

test("builder_mobile_sheet_navigation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}e2e/builder-layout.html`);
  const trigger = page.getByRole("button", {
    name: "Open checkpoints and preview",
  });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Checkpoints and preview" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("tabpanel", { name: "Checkpoints 2/10" }),
  ).toBeVisible();
  const checkpoints = dialog.getByRole("tab", { name: "Checkpoints 2/10" });
  await checkpoints.focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    dialog.getByRole("tab", { name: "Preview Draft" }),
  ).toBeFocused();
  await expect(
    dialog.getByRole("tabpanel", { name: "Preview Draft" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(
    dialog.getByRole("tab", { name: "Preview Draft" }),
  ).toHaveAttribute("aria-selected", "true");
  await page.setViewportSize({ width: 900, height: 844 });
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("complementary")).toBeVisible();
});

test("builder phone sheet uses accessible light and dark tabs and version controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}e2e/builder-layout.html`);
  await page
    .getByRole("button", { name: "Open checkpoints and preview" })
    .click();
  const tablist = page.getByRole("tablist");
  await expect(tablist).toBeVisible();
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.evaluate((mode) => {
      document.documentElement.dataset.theme = mode;
    }, theme);
    await tablist.getByRole("tab", { name: /^Checkpoints/ }).click();
    expect(
      (
        await new AxeBuilder({ page })
          .include(".builder-tabs")
          .withRules(["color-contrast"])
          .analyze()
      ).violations,
    ).toEqual([]);
    const trackColor = await tablist.evaluate((tabs, sentinel) => {
      tabs.style.setProperty("--raised", sentinel);
      const color = getComputedStyle(tabs).backgroundColor;
      tabs.style.removeProperty("--raised");
      return color;
    }, "rgb(13, 47, 89)");
    expect(trackColor).toEqual("rgb(13, 47, 89)");
    const preview = tablist.getByRole("tab", { name: /^Preview/ });
    await preview.click();
    const versions = page.getByRole("group", { name: "Version" });
    await expect(versions).toBeVisible();
    const targets = [
      ...(await tablist.getByRole("tab").all()),
      ...(await versions.getByRole("button").all()),
    ];
    for (const target of targets) {
      const box = await target.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
  }
});
