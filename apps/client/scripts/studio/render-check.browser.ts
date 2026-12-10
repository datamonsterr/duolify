// @vitest-environment node
import { chromium, type Browser, type Page } from "@playwright/test";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  checkSlide,
  prepareSlide,
  STAGES,
  type CompiledSlide,
} from "./render-check";

const stage = STAGES[0];

function slide(markup: string): CompiledSlide {
  return {
    scene: "sample",
    html: `<style>
      html, body { margin: 0; background: white; color: black; }
      section { position: relative; width: 480px; height: 200px; }
      p { margin: 0; }
    </style><main><section data-duo-region="main">${markup}</section></main>`,
  };
}

describe("Studio render rules", () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  beforeEach(async () => {
    page = await browser.newPage();
  });
  afterEach(async () => {
    await page.close();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("uses the painted contrast under HTML and SVG text at the 4.5 threshold", async () => {
    const input = slide(`
      <div style="background: linear-gradient(90deg, white 45%, #eee)">
        <p id="passes" data-duo-text style="color: #767676">Good contrast</p>
        <p id="fails" data-duo-text style="color: #777; font-size: 30px">Low contrast</p>
      </div>
      <svg width="480" height="70">
        <text id="__svg-label" data-duo-text x="10" y="30" fill="#aaa">Low contrast</text>
      </svg>`);
    const issues = await checkSlide(page, input, stage);
    expect(
      issues
        .filter(({ mode }) => mode === "reduced-timeline-on")
        .map(({ code, elementId }) => [code, elementId]),
    ).toEqual([
      ["render.contrast", "fails"],
      ["render.contrast", "__svg-label"],
    ]);
  });

  it("reports a child clipped by an intermediate ancestor with its own ID", async () => {
    const input = slide(`
      <div style="height: 25px; overflow: hidden">
        <p id="part" data-duo-text style="padding-top: 18px">Cut off</p>
      </div>`);
    expect(await checkSlide(page, input, stage)).toContainEqual({
      stage: stage.name,
      scene: input.scene,
      region: "main",
      elementId: "part",
      code: "render.clipped",
      mode: "reduced-timeline-on",
    });
  });

  it("treats KaTeX glyphs as one formula and inspects both settled KR-1 states", async () => {
    const input = {
      ...slide(`
        <div id="formula" data-duo-text>
          <div id="__one" style="position:absolute">
            <span class="katex"><span class="katex-html">X<span style="margin-left:-.5em">²</span></span></span>
          </div>
          <div id="__two" style="position:absolute;left:300px">
            <span class="katex"><span class="katex-html">Result</span></span>
          </div>
        </div>
        <p id="label" data-duo-text style="position:absolute">Label</p>`),
      durationMs: 1000,
      timeline: [
        { at: 500, target: "__one", effect: "fade_out", dur: 100 },
        { at: 500, target: "__two", effect: "reveal", dur: 100 },
      ],
    } satisfies CompiledSlide;
    expect(
      (await checkSlide(page, input, stage)).filter(
        ({ mode }) => mode === "reduced-timeline-on",
      ),
    ).toEqual([
      {
        stage: stage.name,
        scene: input.scene,
        region: "main",
        elementId: "formula",
        relatedElementId: "label",
        code: "render.overlap",
        mode: "reduced-timeline-on",
      },
    ]);
    const frame = await prepareSlide(page, input, stage);
    expect(
      await frame
        .locator("#__one")
        .evaluate((el) => getComputedStyle(el).opacity),
    ).toBe("0");
    expect(
      await frame
        .locator("#__two")
        .evaluate((el) => getComputedStyle(el).opacity),
    ).toBe("1");
  });

  it("runs raw markup in an opaque frame whose policy blocks outside resources", async () => {
    const input = slide(`
      <script>
        const blocked = [];
        document.addEventListener("securitypolicyviolation", ({ violatedDirective }) => {
          blocked.push(violatedDirective);
          document.body.dataset.blocked = blocked.sort().join(",");
        });
        fetch("https://render-check.invalid/private").catch(() => {});
        try { parent.document.body.dataset.escaped = "true"; } catch {}
      </script>
      <img src="https://render-check.invalid/image" alt="">
      <p id="content" data-duo-text>Body</p>`);
    const frame = await prepareSlide(page, input, stage);
    await frame.waitForFunction(
      () => document.body.dataset.blocked === "connect-src,img-src",
    );
    expect(await frame.evaluate(() => window.origin)).toBe("null");
    expect(await page.locator("body").getAttribute("data-escaped")).toBeNull();
  });
});
