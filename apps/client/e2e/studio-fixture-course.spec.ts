import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { test, expect } from "./accounts-fixture";
import type { Manifest } from "../src/features/player/manifest";

async function openFixture(page: Page, lesson: string, withAlignment = true) {
  const bundle = new URL(
    `../../../engine/studio/fixtures/${lesson === "fun" || lesson === "banter" ? "fun" : "course"}/compiled/`,
    import.meta.url,
  );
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

test("plays every Studio practice widget with reduced motion and keyboard controls", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/v1/lessons/fun/") &&
      request.method() !== "GET"
    )
      writes.push(`${request.url()} ${request.postData()}`);
  });
  await page.addInitScript(() => {
    addEventListener("message", (event) => {
      if (
        event.data?.type === "widget_interacted" &&
        event.source ===
          document.querySelector('iframe[title^="Slide "]')?.contentWindow
      ) {
        const attr = document.documentElement.dataset;
        attr.widgetEvents = JSON.stringify([
          ...JSON.parse(attr.widgetEvents ?? "[]"),
          event.data,
        ]);
      }
    });
  });
  const { time, play } = await openFixture(page, "fun");
  const next = page.getByRole("button", { name: "Next", exact: true });
  const expected = [];
  const widgets = [
    "tap-reveal",
    "flip-cards",
    "drag-match",
    "quick-check",
    "predict",
  ] as const;
  for (const [index, widget] of widgets.entries()) {
    const frame = page.frameLocator(`iframe[title="Slide ${index + 1}"]`);
    const continueButton = frame.getByRole("button", {
      name: "Continue",
      exact: true,
    });
    await expect(continueButton).toBeVisible();
    await expect(play).toBeVisible();
    const held = await time.inputValue();
    await page.waitForTimeout(300);
    expect(await time.inputValue()).toBe(held);
    let outcome = "skipped";
    if (widget === "tap-reveal") {
      await frame
        .getByRole("button", { name: "The budget raccoon" })
        .press("Enter");
      await expect(frame.locator(".practice-detail")).toHaveText(
        "It audits every acorn.",
      );
      await expect(frame.locator(".practice-detail")).toBeVisible();
      outcome = "revealed";
    } else if (widget === "flip-cards") {
      const card = frame.getByRole("button", {
        name: "Principal",
        exact: true,
      });
      await card.press("Space");
      await expect(
        frame
          .locator(".practice-detail")
          .filter({ hasText: "The starting amount." }),
      ).toBeVisible();
      await expect(card).toHaveCSS("transform", "none");
      outcome = "revealed";
    } else if (widget === "drag-match") {
      await frame
        .getByRole("button", { name: "Principal", exact: true })
        .press("Enter");
      await frame
        .getByRole("button", { name: "Starting amount", exact: true })
        .press("Enter");
      await expect(frame.getByRole("status")).toHaveText("Pair matched.");
      outcome = "matched";
    } else if (widget === "quick-check") {
      await frame
        .getByRole("button", { name: "Both years pay the same" })
        .press("Enter");
      await expect(
        frame.locator("[data-feedback]").filter({
          hasText:
            "The second year earns interest on the first year's interest.",
        }),
      ).toBeVisible();
      outcome = "answered";
    }
    if (widget !== "tap-reveal" && widget !== "quick-check")
      await continueButton.press("Enter");
    if (widget === "predict")
      await expect(
        frame
          .locator("[data-feedback]")
          .filter({ hasText: "The raccoon reinvests every acorn." }),
      ).toBeVisible();
    expected.push({
      type: "widget_interacted",
      slide_index: index,
      widget,
      outcome,
    });
    await expect
      .poll(async () => Number(await time.inputValue()))
      .toBeGreaterThan(Number(held));
    if (index < widgets.length - 1) await next.press("Enter");
  }
  await expect
    .poll(async () =>
      JSON.parse(
        (await page.locator("html").getAttribute("data-widget-events")) ?? "[]",
      ),
    )
    .toEqual(expected);
  expect(
    writes.every(
      (write) => write.includes("/position") || write.includes("/progress"),
    ),
  ).toBe(true);
  expect(JSON.stringify(writes)).not.toMatch(
    /Both years pay the same|audits every acorn|Starting amount/,
  );
  const persisted = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  expect(persisted).not.toMatch(/Both years pay the same|widget_interacted/);
  await page
    .getByRole("button", { name: "Previous", exact: true })
    .press("Enter");
  const quickCheck = page.frameLocator('iframe[title="Slide 4"]');
  await expect(
    quickCheck.getByRole("button", { name: "Continue" }),
  ).toBeVisible();
  await expect(quickCheck.locator("[data-feedback]").first()).toBeHidden();
});

test("reveals the cast's dialogue at its compiled cues", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { time, pause, manifest } = await openFixture(page, "banter");
  const frame = page.frameLocator('iframe[title="Slide 1"]');
  await expect(frame.getByRole("img", { name: "Glint" })).toBeVisible();
  await pause.click();
  await time.fill("0");
  await expect(
    frame.getByText("The budget raccoon is ready for an audit."),
  ).toBeVisible();
  await expect(
    frame.getByText("Do acorns count as liquid assets?"),
  ).toBeHidden();
  await time.fill(String(manifest.slides[0].duration_ms));
  await expect(frame.getByText("Only when it rains.")).toBeVisible();
});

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
