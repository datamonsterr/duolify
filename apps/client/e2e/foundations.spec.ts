import { test as componentTest, type Locator } from "@playwright/test";
import { expect, test } from "./accounts-fixture";

async function expectWholeWords(label: Locator) {
  await expect(label).toBeVisible();
  const splitWords = await label.evaluate(async (element) => {
    await document.fonts.ready;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const split: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of (node.textContent ?? "").matchAll(/\S+/g)) {
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (range.getClientRects().length > 1) split.push(word[0]);
      }
    }
    return split;
  });
  expect(splitWords).toEqual([]);
  await expect(label).toHaveCSS("overflow-wrap", "normal");
  await expect(label).toHaveCSS("hyphens", "manual");
}

for (const width of [390, 1440]) {
  test(`marketplace and Friends keep label words whole at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/marketplace");
    await expectWholeWords(
      page.getByRole("button", { name: "Search", exact: true }),
    );
    await expect(page.getByRole("combobox", { name: "Sort" })).toHaveCSS(
      "appearance",
      "none",
    );

    for (const [endpoint, json] of Object.entries({
      friends: { friends: [] },
      "friend-requests": { incoming: [], outgoing: [] },
      blocks: { blocks: [] },
      nudges: { nudges: [], unread: 0 },
    })) {
      await page.route(`**/v1/social/${endpoint}`, (route) =>
        route.fulfill({ json }),
      );
    }
    await page.goto("/friends");
    for (const name of ["Friends · 0", "Requests · 0"]) {
      const tab = page.getByRole("tab", { name });
      await expectWholeWords(tab);
      await expect(tab).toBeEnabled();
      await expect(tab).not.toHaveCSS("border-top-style", "dashed");
    }
  });

  for (const colorScheme of ["light", "dark"] as const) {
    componentTest(
      `C1/C2 component states at ${width}px in ${colorScheme}`,
      async ({ page }, testInfo) => {
        await page.setViewportSize({
          width,
          height: width === 390 ? 844 : 900,
        });
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.goto("/sign-in");
        const states = page.getByRole("region", {
          name: "Shared control states",
        });
        await page.evaluate(() => {
          document.body.innerHTML = `
          <section aria-label="Shared control states" style="display:grid;gap:1rem;padding:1rem">
            <div><button class="btn">Continue</button>
            <button class="btn sec">Skip for now</button></div>
            <div><button class="duo-button" disabled aria-busy="true">Saving…</button>
            <button class="btn" disabled data-unavailable aria-describedby="reason">Check answer</button>
            <span id="reason">Select an answer first</span></div>
            <label>Starting level <select><option>Beginner</option></select></label>
            <label>Position <input type="range" value="40" style="--range-fill:40%"></label>
          </section>`;
        });
        const secondary = states.getByRole("button", { name: "Skip for now" });
        await expect(secondary).toBeEnabled();
        await expect(secondary).toHaveCSS("border-top-style", "solid");
        await secondary.hover();
        await states.screenshot({
          path: testInfo.outputPath("secondary-hover.png"),
        });
        const colors = await secondary.evaluate((button) => {
          const { backgroundColor, color } = getComputedStyle(button);
          const probe = document.createElement("span");
          button.append(probe);
          const resolve = (token: string) => {
            probe.style.color = `var(${token})`;
            return getComputedStyle(probe).color;
          };
          const result = {
            backgroundColor,
            color,
            raised: resolve("--raised"),
            secondary: resolve("--secondary"),
            primaryHover: resolve("--primary-hover"),
          };
          probe.remove();
          return result;
        });
        expect(colors.backgroundColor).toBe(colors.raised);
        expect(colors.backgroundColor).not.toBe(colors.primaryHover);
        expect(colors.color).toBe(colors.secondary);
        if (width >= 768) {
          expect(
            await secondary.evaluate(
              (button) =>
                button.clientWidth < button.parentElement!.clientWidth,
            ),
          ).toBe(true);
        }
        await expect(states.getByRole("button", { name: "Saving…" })).toHaveCSS(
          "border-top-style",
          "solid",
        );
        const unavailable = states.getByRole("button", {
          name: "Check answer",
        });
        await expect(unavailable).toHaveCSS("border-top-style", "dashed");
        await expect(unavailable).toHaveCSS("cursor", "not-allowed");
        await expect(unavailable).toHaveAccessibleDescription(
          "Select an answer first",
        );
        await expect(states.getByRole("combobox")).toHaveCSS(
          "appearance",
          "none",
        );
        const range = states.getByRole("slider");
        await expect(range).toHaveCSS("appearance", "none");
        await range.press("ArrowRight");
        await expect(range).toHaveValue("41");

        // Focus-visible: keyboard focus draws the token outline on real controls.
        const primary = states.getByRole("button", { name: "Continue" });
        for (const control of [primary, secondary]) {
          await control.focus();
          await page.keyboard.press("Shift+Tab");
          await page.keyboard.press("Tab");
          await expect(control).toBeFocused();
          const outline = await control.evaluate((element) => {
            const probe = document.createElement("span");
            element.append(probe);
            probe.style.color = "var(--focus)";
            const focus = getComputedStyle(probe).color;
            probe.remove();
            const style = getComputedStyle(element);
            return {
              style: style.outlineStyle,
              width: style.outlineWidth,
              offset: style.outlineOffset,
              color: style.outlineColor,
              focus,
            };
          });
          expect(outline).toMatchObject({
            style: "solid",
            width: "3px",
            offset: "3px",
          });
          expect(outline.color).toBe(outline.focus);
        }
        await primary.evaluate((element) => element.blur());
        await expect(primary).toHaveCSS("outline-style", "none");

        // Pressed: holding the pointer on an enabled button moves it down by the press offset.
        await page.emulateMedia({
          colorScheme,
          reducedMotion: "no-preference",
        });
        const box = (await primary.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await expect(primary).toHaveCSS(
          "transform",
          "matrix(1, 0, 0, 1, 0, 3)",
        );
        await page.mouse.up();
        await expect(primary).toHaveCSS("transform", "none");
      },
    );
  }
}
