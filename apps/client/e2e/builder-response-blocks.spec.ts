import { test, expect } from "@playwright/test";
import {
  createServer,
  optimizeDeps,
  resolveConfig,
  type InlineConfig,
  type ViteDevServer,
} from "vite";
let server: ViteDevServer;
let origin: string;
test.beforeAll(async () => {
  const config: InlineConfig = {
    define: { __BUILD_ID__: JSON.stringify("builder-blocks-keyboard") },
    // A fixed dependency set prevents optimizer reloads while the fixture is mounting.
    optimizeDeps: {
      noDiscovery: true,
      include: [
        "react",
        "react-dom/client",
        "react/jsx-dev-runtime",
        "ajv",
        "posthog-js",
      ],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false },
    plugins: [
      {
        name: "builder-blocks-keyboard-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (request, response, next) => {
            if (request.url !== "/__builder_blocks") return next();
            const html = await vite.transformIndexHtml(
              "/__builder_blocks",
              '<html><head></head><body><div id="root"></div><script type="module" src="/src/features/courses/builder/blocks/KeyboardHarness.tsx"></script></body></html>',
            );
            response.setHeader("Content-Type", "text/html");
            response.end(html);
          });
        },
      },
    ],
  };
  // Complete prebundling before Chromium requests the first module.
  await optimizeDeps(await resolveConfig(config, "serve"));
  server = await createServer(config);
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(async () => {
  await server?.close();
});
for (const rtl of [false, true]) {
  test(`builder_response_blocks_keyboard ${rtl ? "RTL dark" : "light"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: rtl ? 360 : 1280, height: 900 });
    await page.goto(`${origin}__builder_blocks`);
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
