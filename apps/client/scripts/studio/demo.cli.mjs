import console from "node:console";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const [bundle, output] = process.argv.slice(2);
if (!bundle || !output) {
  console.error(
    "Usage: mise run studio:demo -- <compiled-directory> <output-directory>",
  );
  process.exitCode = 2;
} else {
  const vite = await createServer({
    root: fileURLToPath(new URL("../../", import.meta.url)),
    configFile: false,
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  try {
    const { loadCompiledSlides, prepareSlide, STAGES } =
      await vite.ssrLoadModule("/scripts/studio/render-check.ts");
    const { fallbackTimeline } = await vite.ssrLoadModule(
      "/src/features/lesson-player/timeline.ts",
    );
    const slides = await loadCompiledSlides(bundle, "lesson-1");
    const dialogue = slides.find((slide) => slide.scene === "scene-1");
    const teaching = slides.find((slide) => slide.scene === "scene-2");
    const practice = slides.find((slide) =>
      slide.html.includes('data-studio-widget="tap-reveal"'),
    );
    if (!dialogue || !teaching || !practice)
      throw new Error(
        "Lesson must contain dialogue, teaching, and tap-reveal Slides",
      );

    await mkdir(output, { recursive: true });
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        offline: true,
        serviceWorkers: "block",
      });
      const page = await context.newPage();
      const captures = [
        { slide: dialogue, name: "1-dialogue", interact: false },
        { slide: practice, name: "2-practice-before", interact: false },
        { slide: practice, name: "3-practice-after", interact: true },
        { slide: teaching, name: "4-teaching", interact: false },
      ];
      for (const stage of STAGES) {
        for (const capture of captures) {
          const frame = await prepareSlide(page, capture.slide, stage);
          if (capture.slide === dialogue) {
            const callback = fallbackTimeline({
              duration_ms: dialogue.durationMs,
              narration_text: dialogue.narrationText ?? "",
              timeline: dialogue.timeline,
            }).find(({ target }) => target === "__main-bubble-2");
            if (!callback) throw new Error("Dialogue has no callback bubble");
            await frame.evaluate(
              () => delete document.documentElement.dataset.studioTime,
            );
            await page.evaluate((time) => {
              document
                .querySelector("iframe")
                ?.contentWindow?.postMessage({ type: "tick", time }, "*");
            }, callback.at);
            await frame.waitForFunction(
              (time) =>
                document.documentElement.dataset.studioTime === String(time),
              callback.at,
            );
          }
          if (capture.interact) {
            const card = frame
              .locator('[data-studio-widget] [data-action="card"]')
              .first();
            await card.click();
            await frame
              .locator(`#${await card.getAttribute("aria-controls")}`)
              .waitFor({ state: "visible" });
          }
          const destination = join(
            output,
            `${capture.name}-${stage.width === 1280 ? "desktop" : "phone"}.png`,
          );
          await page.screenshot({ path: destination, animations: "disabled" });
          console.log(destination);
        }
      }
      await context.close();
    } finally {
      await browser.close();
    }
  } finally {
    await vite.close();
  }
}
