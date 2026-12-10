import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { test, expect } from "./accounts-fixture";
import type { Manifest } from "../src/features/player/manifest";

const bundle = new URL(
  "../../../engine/studio/fixtures/course/compiled/",
  import.meta.url,
);
async function openFixture(page: Page, lesson: string, withAlignment = true) {
  const manifest = JSON.parse(
    readFileSync(new URL(`lessons/${lesson}/manifest.json`, bundle), "utf8"),
  ) as Manifest;
  let alignmentStarts: number[] | undefined;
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
    if (slide.slide_id === "compare" && withAlignment) {
      const characters = [...slide.narration_text];
      const start = characters.map((_, index) => index * 80);
      alignmentStarts = start;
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
    alignmentStarts,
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
  const pausedAt = await time.inputValue();
  await page.waitForTimeout(500);
  expect(await time.inputValue()).toBe(pausedAt);
  const end = manifest.slides[0].duration_ms;
  await time.fill(String(end - 500));
  await expect(time).toHaveValue(String(end - 500));
  await play.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-studio-slide-ended",
    "true",
  );
});

for (const [reducedMotion, withAlignment] of [
  ["no-preference", true],
  ["reduce", true],
  ["reduce", false],
] as const) {
  const source = withAlignment ? "word alignment" : "proportional timing";
  test(`uses ${source} for each compiled cue with ${reducedMotion} motion`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const { time, pause, manifest, alignmentStarts } = await openFixture(
      page,
      "basics",
      withAlignment,
    );
    const next = page.getByRole("button", { name: "Next", exact: true });
    await next.click();
    await next.click();
    const frame = page.frameLocator('iframe[title="Slide 3"]');
    await expect(frame.locator("#balances svg:visible")).toHaveCount(1);
    await pause.click();
    const slide = manifest.slides[2];
    const words = [...slide.narration_text.matchAll(/[^\p{White_Space}]+/gu)];
    const seekStep = Number(await time.getAttribute("step"));
    const clear = "rgba(0, 0, 0, 0)";
    const highlighted = "rgba(247, 180, 48, 0.4)";
    for (const [target, word] of [
      ["balances", "compound"],
      ["heading", "simple"],
    ]) {
      const cue = words.findIndex(([token]) => token === word);
      expect(cue).toBeGreaterThan(0);
      expect(slide.timeline).toContainEqual(
        expect.objectContaining({ target, at: { cue } }),
      );
      const codePoint = [...slide.narration_text.slice(0, words[cue].index)]
        .length;
      const at = alignmentStarts
        ? alignmentStarts[codePoint]
        : Math.round((slide.duration_ms * cue) / words.length);
      const after = Math.ceil(at / seekStep) * seekStep;
      const element = frame.locator(`#${target}`);
      await time.fill(String(after - seekStep));
      await expect(element).toHaveCSS("background-color", clear);
      if (reducedMotion === "no-preference") {
        await time.fill(String(after + seekStep));
        await expect(element).not.toHaveCSS("background-color", clear);
        await expect(element).not.toHaveCSS("background-color", highlighted);
      }
      await time.fill(
        String(reducedMotion === "reduce" ? after : after + 1000),
      );
      await expect(element).toHaveCSS("background-color", highlighted);
      await time.fill("0");
      await expect(element).toHaveCSS("background-color", clear);
    }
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
