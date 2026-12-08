import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect } from "./accounts-fixture";

const narration = "First draw then light";
const html = `<div id="root"><svg viewBox="0 0 160 40" width="160" height="40">
  <path id="stroke" d="M 20 20 H 120" stroke="#2764ad" stroke-width="4"/>
</svg><p id="caption">A line</p></div>`;

async function openTimeline(page: Page, aligned = false) {
  const base = "/v1/lessons/sky/slides/sky-1";
  await page.route(`**${base}`, (route) => route.fulfill({ json: { html } }));
  await page.route(`**${base}/narration/alignment`, (route) =>
    route.fulfill({
      json: {
        version: 1,
        characters: [...narration],
        duration_ms: 3000,
        start_ms: [...narration].map((_, i) =>
          i < 11 ? i * 50 : 900 + (i - 11) * 200,
        ),
        end_ms: [...narration].map((_, i) =>
          i < 11 ? i * 50 + 50 : 1000 + (i - 11) * 200,
        ),
      },
    }),
  );
  await page.route("**/v1/lessons/sky/manifest", (route) =>
    route.fulfill({
      json: {
        lesson_id: "sky",
        course_id: "astronomy",
        title: "Drawing a line",
        version: 1,
        asset_origin: "https://assets.example.test",
        slides: [
          {
            slide_id: "sky-1",
            html_sha256: createHash("sha256").update(html).digest("hex"),
            asset_sha256: {},
            duration_ms: 3000,
            html_url: base,
            assets: [],
            checkpoints: [],
            narration_status: aligned ? "ready" : "disabled",
            narration: aligned
              ? {
                  alignment_url: `${base}/narration/alignment`,
                  audio_url: `${base}/narration/audio`,
                  duration_ms: 3000,
                  characters: narration.length,
                }
              : undefined,
            narration_text: narration,
            timeline: [
              { at: 100, target: "stroke", effect: "draw", dur: 600 },
              {
                at: { cue: 2 },
                target: "caption",
                effect: "highlight",
                dur: 400,
              },
            ],
          },
        ],
      },
    }),
  );
  await page.goto("/lesson/sky");
  const stage = page.frameLocator('iframe[title="Slide 1"]');
  return {
    stroke: stage.locator("#stroke"),
    caption: stage.locator("#caption"),
    time: page.getByRole("slider", { name: "Slide time" }),
  };
}

for (const aligned of [false, true]) {
  test(`draw redraws after seeking and highlight uses ${aligned ? "alignment" : "word position"}`, async ({
    page,
  }) => {
    const { stroke, caption, time } = await openTimeline(page, aligned);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await time.fill("0");
    await expect(stroke).toHaveCSS("stroke-dashoffset", "100px");
    await expect(caption).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(stroke).toHaveCSS("stroke-dashoffset", "0px");
    // A slow machine may let the 3 s slide end first; seeking works paused or ended.
    await page
      .getByRole("button", { name: "Pause", exact: true })
      .click({ timeout: 1000 })
      .catch(() => undefined);
    await time.fill("1400");
    if (aligned)
      await expect(caption).not.toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
    else
      await expect(caption).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await time.fill("2000");
    await expect(caption).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await time.fill("0");
    await expect(stroke).toHaveCSS("stroke-dashoffset", "100px");
    await page.getByRole("button", { name: "Speed 1x", exact: true }).click();
    await expect
      .poll(() =>
        stroke.evaluate((el) => el.getAnimations().map((a) => a.playbackRate)),
      )
      .toEqual([1.25, 1.25]);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(stroke).toHaveCSS("stroke-dashoffset", "0px");
  });
}

test("finished steps hold their end state while playing", async ({ page }) => {
  const { stroke, time } = await openTimeline(page);
  // The stroke ends at 700 ms; sample during active playback, well after that.
  await expect
    .poll(async () => Number(await time.inputValue()), { timeout: 5000 })
    .toBeGreaterThan(900);
  const samples = await stroke.evaluate(async (el) => {
    const out: string[] = [];
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      out.push(getComputedStyle(el).strokeDashoffset);
    }
    return out;
  });
  expect(new Set(samples)).toEqual(new Set(["0px"]));
  await expect(
    page.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
});

test("reduced motion jumps to each end state at its scheduled time", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { stroke, caption, time } = await openTimeline(page);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await time.fill("0");
  await expect(stroke).toHaveCSS("stroke-dashoffset", "100px");
  await time.fill("100");
  await expect(stroke).toHaveCSS("stroke-dashoffset", "0px");
  await expect(caption).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await time.fill("1500");
  await expect(caption).toHaveCSS(
    "background-color",
    "rgba(247, 180, 48, 0.4)",
  );
});
