import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { test, expect } from "./accounts-fixture";
import type { Manifest } from "../src/features/player/manifest";

const bundle = new URL(
  "../../../engine/studio/fixtures/course/compiled/",
  import.meta.url,
);
const cueAt = 2400;

async function openFixture(page: Page, lesson: string) {
  const manifest = JSON.parse(
    readFileSync(new URL(`lessons/${lesson}/manifest.json`, bundle), "utf8"),
  ) as Manifest;
  for (const slide of manifest.slides) {
    const html = readFileSync(
      new URL(`lessons/studio/html/${slide.html_sha256}.html`, bundle),
      "utf8",
    );
    const assets = slide.assets.map((url) => ({
      url,
      mime: "font/woff2",
      data: readFileSync(
        new URL(new URL(url).pathname.slice(1), bundle),
      ).toString("base64"),
    }));
    await page.route(`**${slide.html_url}`, (route) =>
      route.fulfill({ json: { html, assets } }),
    );
    if (slide.slide_id === "compare") {
      const characters = [...slide.narration_text];
      const position = [...slide.narration_text.split("compound")[0]].length;
      expect(position).toBeLessThan(characters.length);
      const start = characters.map((_, index) =>
        Math.floor((index * cueAt) / position),
      );
      const end = [...start.slice(1), start[start.length - 1] + 100];
      const alignment_url = `${slide.html_url}/narration/alignment`;
      slide.narration_status = "ready";
      slide.narration = {
        alignment_url,
        audio_url: `${slide.html_url}/narration/audio`,
        duration_ms: end[end.length - 1],
        characters: characters.length,
      };
      await page.route(`**${alignment_url}`, (route) =>
        route.fulfill({
          json: {
            version: 1,
            characters,
            duration_ms: end[end.length - 1],
            start_ms: start,
            end_ms: end,
          },
        }),
      );
    }
  }
  await page.route(`**/v1/lessons/${lesson}/manifest`, (route) =>
    route.fulfill({ json: manifest }),
  );
  await page.goto(`/lesson/${lesson}`);
  return {
    manifest,
    time: page.getByRole("slider", { name: "Slide time" }),
    play: page.getByRole("button", { name: "Play", exact: true }),
    pause: page.getByRole("button", { name: "Pause", exact: true }),
  };
}

test("plays, pauses, seeks and ends a compiled slide", async ({ page }) => {
  await page.addInitScript(() => {
    addEventListener("message", (event) => {
      if (
        event.data?.type === "ended" &&
        event.source ===
          document.querySelector('iframe[title^="Slide "]')?.contentWindow
      )
        document.documentElement.dataset.studioSlideEnded = "true";
    });
  });
  const { time, play, pause, manifest } = await openFixture(page, "basics");
  await expect(
    page.frameLocator('iframe[title="Slide 1"]').locator("#heading"),
  ).toHaveText("Two ways to earn interest");
  await pause.click();
  await time.fill("0");
  await expect(time).toHaveValue("0");
  await play.click();
  await expect
    .poll(async () => Number(await time.inputValue()))
    .toBeGreaterThan(0);
  await pause.click();
  const end = manifest.slides[0].duration_ms;
  await time.fill(String(end - 500));
  await expect(time).toHaveValue(String(end - 500));
  await play.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-studio-slide-ended",
    "true",
  );
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`uses word alignment with ${reducedMotion} motion`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    const { time, pause } = await openFixture(page, "basics");
    const next = page.getByRole("button", { name: "Next", exact: true });
    await next.click();
    await next.click();
    const chart = page
      .frameLocator('iframe[title="Slide 3"]')
      .locator("#balances");
    await expect(chart.locator("svg")).toBeVisible();
    await pause.click();
    const clear = "rgba(0, 0, 0, 0)";
    const highlighted = "rgba(247, 180, 48, 0.4)";
    await time.fill(String(cueAt - 100));
    await expect(chart).toHaveCSS("background-color", clear);
    if (reducedMotion === "reduce") {
      await time.fill(String(cueAt));
      await expect(chart).toHaveCSS("background-color", highlighted);
    } else {
      await time.fill(String(cueAt + 100));
      await expect(chart).not.toHaveCSS("background-color", clear);
      await expect(chart).not.toHaveCSS("background-color", highlighted);
      await time.fill(String(cueAt + 1000));
      await expect(chart).toHaveCSS("background-color", highlighted);
    }
    await time.fill("0");
    await expect(chart).toHaveCSS("background-color", clear);
  });
}

test("loads compiled KaTeX font assets inside the player sandbox", async ({
  page,
}) => {
  await openFixture(page, "practice");
  const formula = page
    .frameLocator('iframe[title="Slide 1"]')
    .locator(".katex");
  await expect(formula).toBeVisible();
  await expect
    .poll(() =>
      formula.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].some(
          (font) => font.status === "loaded" && font.family.includes("KaTeX"),
        );
      }),
    )
    .toBe(true);
});
