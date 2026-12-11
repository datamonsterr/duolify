import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const studio = join(root, "engine/studio");
const clippedTitle = "fixtures/render/phone-clipped-title.duo.json";
const scratch = process.env.QA_SCRATCH_DIR;
assert.ok(scratch, "Run Studio acceptance under mise run qa:run");

function task(name, ...args) {
  const result = spawnSync("mise", ["run", name, "--", ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
  });
  assert.ifError(result.error);
  return result;
}

function compile(source, outputName) {
  const output = join(scratch, outputName);
  const result = task(
    "studio:compile",
    resolve(studio, source),
    "--out",
    output,
  );
  assert.equal(result.status, 0, result.stderr);
  return output;
}

test("phone-only clipped title blocks the CLI without modifying the bundle", () => {
  const output = compile(clippedTitle, "clipped");
  const paths = readdirSync(output, { recursive: true }).sort();
  const result = task("studio:render-check", output);
  assert.equal(result.status, 1, result.stderr);
  const { issues } = JSON.parse(result.stdout);
  assert.ok(
    issues.some(
      ({ stage, scene, elementId, region, code }) =>
        stage === "360x640" &&
        scene === "long-title" &&
        elementId === "heading" &&
        region === "title" &&
        code === "render.clipped",
    ),
    result.stdout,
  );
  assert.ok(
    issues.every(({ stage }) => stage === "360x640"),
    result.stdout,
  );
  assert.equal(task("studio:render-check", output).stdout, result.stdout);
  assert.deepEqual(readdirSync(output, { recursive: true }).sort(), paths);
});

test("a comparison with one series fails validation before any bundle is written", () => {
  const output = join(scratch, "one-series");
  const source = join(studio, "fixtures/render/one-series.duo.json");
  const result = task("studio:compile", source, "--out", output);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /chart\.title_data_mismatch/);
  assert.match(result.stderr, /Compound/);
  assert.equal(existsSync(output), false);
});

test("the same title scene with shorter copy passes both stages", () => {
  const source = join(scratch, "fixed-title.duo.json");
  const course = JSON.parse(readFileSync(join(studio, clippedTitle), "utf8"));
  course.lessons[0].scenes[0].elements[0].text = "Compound investing";
  writeFileSync(source, JSON.stringify(course));
  assertRenderPass(compile(source, "fixed-title"));
});

test("the two-series comparison passes both stages", () => {
  assertRenderPass(
    compile("registry/layout/chart@1/fixture.duo.json", "fixed-comparison"),
  );
});

function assertRenderPass(bundle) {
  const result = task("studio:render-check", bundle);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout).issues, []);
}

test("the committed fixture Course passes render check", () => {
  assertRenderPass(join(studio, "fixtures/course/compiled"));
});

test("M0 title and chart defects and blank final content block both stages", () => {
  const output = join(scratch, "m0-gallery");
  const paths = join(output, "lessons/studio/html");
  const alias = join(output, "lessons/basics");
  mkdirSync(paths, { recursive: true });
  mkdirSync(alias, { recursive: true });
  const manifest = JSON.parse(
    readFileSync(
      join(studio, "fixtures/course/compiled/lessons/basics/manifest.json"),
      "utf8",
    ),
  );
  const cases = [
    ["m0-clipped-title", "title", "x-e1", "render.clipped", undefined],
    ["m0-chart-labels", "visual", "chart-title", "render.overlap", "value-120"],
    ["blank-content", "stage", "root", "render.blank_slide", undefined],
  ];
  manifest.slides = cases.map(([scene]) => {
    const html = readFileSync(join(studio, "fixtures/render", scene + ".html"));
    const digest = createHash("sha256").update(html).digest("hex");
    writeFileSync(join(paths, digest + ".html"), html);
    return {
      ...manifest.slides[0],
      slide_id: scene,
      html_url: "/v1/lessons/basics/slides/" + scene,
      html_sha256: digest,
      assets: [],
      asset_sha256: {},
      timeline:
        scene === "blank-content"
          ? [
              { at: 400, target: "heading", effect: "fade_out", dur: 100 },
              { at: 1500, target: "root", effect: "fade_out", dur: 350 },
            ]
          : [],
      ...(scene === "blank-content" ? { duration_ms: 1850 } : {}),
    };
  });
  writeFileSync(join(alias, "manifest.json"), JSON.stringify(manifest));
  const result = task("studio:render-check", output);
  assert.equal(result.status, 1, result.stderr);
  const { issues } = JSON.parse(result.stdout);
  for (const [scene, region, elementId, code, relatedElementId] of cases) {
    for (const stage of ["1280x720", "360x640"]) {
      assert.ok(
        issues.some(
          (entry) =>
            entry.stage === stage &&
            entry.scene === scene &&
            entry.region === region &&
            entry.code === code &&
            entry.elementId === elementId &&
            entry.relatedElementId === relatedElementId,
        ),
        result.stdout,
      );
    }
  }
});
