import { test, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type ViteDevServer } from "vite";
let server: ViteDevServer;
let origin: string;
let cacheDir: string;
test.beforeAll(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), "duolify-builder-blocks-"));
  server = await createServer({
    cacheDir,
    optimizeDeps: { entries: ["e2e/builder-response-blocks.html"] },
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(async () => {
  try {
    await server?.close();
  } finally {
    if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  }
});
for (const rtl of [false, true]) {
  test(`builder_response_blocks_keyboard ${rtl ? "RTL dark" : "light"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: rtl ? 360 : 1280, height: 900 });
    await page.goto(`${origin}e2e/builder-response-blocks.html`);
    await expect(page.locator(".builder-blocks").first()).toBeVisible();
    await page.evaluate((rtl) => {
      document.documentElement.dir = rtl ? "rtl" : "ltr";
      document.documentElement.dataset.theme = rtl ? "dark" : "light";
    }, rtl);
    const single = page
      .locator('[data-block-type="ask.single"] button')
      .first();
    await single.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("last-action")).toContainText("answer");
    const multi = page.locator('[data-block-type="ask.multi"]');
    const chip = multi.getByRole("button", { name: "Ideas", exact: true });
    await chip.focus();
    await page.keyboard.press("Space");
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(chip.locator("svg")).toHaveCount(1);
    const next = multi.getByRole("button", { name: /Continue ·/ });
    await next.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("last-action")).toContainText("[");
    const why = page.getByRole("button", { name: "Why this plan" });
    await why.focus();
    await page.keyboard.press("Enter");
    await expect(why).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("progressbar")).toBeVisible();
    for (const button of await page.locator(".builder-blocks button").all()) {
      if (await button.isVisible())
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath("response-blocks.png"),
      fullPage: true,
    });
  });
}
