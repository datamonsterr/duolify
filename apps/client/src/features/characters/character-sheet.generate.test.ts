// @vitest-environment node
// Generator, not a test: `mise run client:character-sheet` sets CHARACTER_SHEET_DIR.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";
import { chromium } from "@playwright/test";
import { compileRigSvg, getDefaultCastFixtures } from "./rig";
import type { Expression } from "./types";

const outDir = process.env.CHARACTER_SHEET_DIR;
const expressions: Expression[] = [
  "idle",
  "happy",
  "sad",
  "thinking",
  "celebrate",
];
const slug = (name: string) =>
  name
    .replace(/^Provisional /, "")
    .toLowerCase()
    .replace(/\W+/g, "-");

const CELL = 160;
const GAP = 24;
const LABEL_W = 170;
const HEAD_H = 56;

function sheet(dark: boolean): string {
  const specs = getDefaultCastFixtures();
  // Canvas and text tokens from docs/design/theme.css (light / dark).
  const bg = dark ? "#131f24" : "#f7f9f4";
  const fg = dark ? "#f1f7f2" : "#2b2b2b";
  const font = `'Nunito', ui-rounded, ui-sans-serif, system-ui, sans-serif`;
  // Dark outlines vanish on the dark canvas, so dark sheets get a light rim.
  const rim = dark
    ? `<defs><filter id="rim" x="-10%" y="-10%" width="120%" height="120%"><feMorphology in="SourceAlpha" operator="dilate" radius="2" result="d"/><feFlood flood-color="${fg}" flood-opacity="0.85"/><feComposite in2="d" operator="in" result="r"/><feMerge><feMergeNode in="r"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>`
    : "";
  const width = LABEL_W + expressions.length * (CELL + GAP) + GAP;
  const height = HEAD_H + specs.length * (CELL + GAP) + GAP;
  const text = (
    x: number,
    y: number,
    s: string,
    size: number,
    anchor = "middle",
  ) =>
    `<text x="${x}" y="${y}" fill="${fg}" font-family="${font}" font-size="${size}" text-anchor="${anchor}">${s}</text>`;
  let body = `${rim}<rect width="${width}" height="${height}" fill="${bg}"/>`;
  expressions.forEach((e, c) => {
    body += text(LABEL_W + c * (CELL + GAP) + CELL / 2, 34, e, 18);
  });
  specs.forEach((spec, r) => {
    const y = HEAD_H + r * (CELL + GAP);
    body += text(16, y + CELL / 2 + 6, spec.info.name, 18, "start");
    expressions.forEach((e, c) => {
      const x = LABEL_W + c * (CELL + GAP);
      body += `<svg x="${x}" y="${y}" width="${CELL}" height="${CELL}" viewBox="0 0 160 160"><g${dark ? ' filter="url(#rim)"' : ""}>${compileRigSvg(spec, e).replace(/^<svg[^>]*>|<\/svg>$/g, "")}</g></svg>`;
    });
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${body}</svg>\n`;
}

describe.skipIf(!outDir)("default cast character sheet", () => {
  it("renders 3 characters x 5 expressions with the real rig", async () => {
    const dir = outDir as string;
    mkdirSync(dir, { recursive: true });
    for (const spec of getDefaultCastFixtures()) {
      for (const e of expressions) {
        writeFileSync(
          join(dir, `${slug(spec.info.name)}-${e}.svg`),
          `${compileRigSvg(spec, e)}\n`,
        );
      }
    }
    writeFileSync(join(dir, "sheet.svg"), sheet(false));
    writeFileSync(join(dir, "sheet-dark.svg"), sheet(true));

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ deviceScaleFactor: 1 });
      for (const [dark, name] of [
        [false, "sheet.png"],
        [true, "sheet-dark.png"],
      ] as const) {
        await page.setContent(`<body style="margin:0">${sheet(dark)}</body>`);
        await (await page.$("svg"))!.screenshot({ path: join(dir, name) });
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
});
