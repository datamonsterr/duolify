import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import type * as Render from "./render-check";

const client = resolve(import.meta.dirname, "../..");
const root = resolve(client, "../..");
const studio = join("engine", "studio");
const registry = join(studio, "registry");
const course = join(studio, "fixtures", "course");

function subdirectories(path: string) {
  return readdirSync(join(root, path), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

let vite: ViteDevServer;
let render: typeof Render;
let compiler: string | undefined;

function builtCompiler(): string {
  const output = execFileSync(
    "mise",
    [
      "exec",
      "--",
      "cargo",
      "build",
      "--manifest-path",
      "engine/Cargo.toml",
      "--locked",
      "-q",
      "-p",
      "engine-studio",
      "--bin",
      "duolify-studio",
      "--message-format=json",
    ],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 165_000,
    },
  );
  for (const line of output
    .split("\n")
    .filter((line) => line.startsWith("{"))) {
    const artifact = JSON.parse(line);
    if (
      artifact.reason === "compiler-artifact" &&
      artifact.target.name === "duolify-studio" &&
      typeof artifact.executable === "string"
    ) {
      return artifact.executable;
    }
  }
  throw new Error("Cargo did not produce the Studio compiler executable");
}

test.beforeAll(async () => {
  vite = await createServer({
    root: client,
    configFile: false,
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  render = (await vite.ssrLoadModule(
    "/scripts/studio/render-check.ts",
  )) as typeof Render;
});

test.afterAll(async () => {
  await vite?.close();
});

for (const kind of subdirectories(registry)) {
  for (const preset of subdirectories(join(registry, kind))) {
    test(`registry ${kind}/${preset}`, async ({ page }) => {
      const scratch = process.env.QA_SCRATCH_DIR;
      if (!scratch) throw new Error("Run the screenshot test through qa:run");
      const dir = join(registry, kind, preset);
      const bundle = join(scratch, "compiled-presets", kind, preset);
      const executable = (compiler ??= builtCompiler());
      execFileSync(
        executable,
        ["compile", join(dir, "fixture.duo.json"), "--out", bundle],
        { cwd: root, timeout: 30_000 },
      );
      const slides = await render.loadCompiledSlides(bundle);
      expect(slides.length).toBeGreaterThan(0);
      for (const [slideIndex, slide] of slides.entries()) {
        for (const stage of render.STAGES) {
          expect(await render.checkSlide(page, slide, stage)).toEqual([]);
          const path = [studio, "registry", kind, preset, "baseline"];
          const stem = `${slideIndex > 0 ? `${slide.scene}-` : ""}${stage.name}`;
          await render.prepareSlide(page, slide, stage, async (target) => {
            await expect(page).toHaveScreenshot([
              ...path,
              `${stem}-${target.slice(2)}.png`,
            ]);
          });
          await expect(page).toHaveScreenshot([...path, `${stem}.png`]);
        }
      }
    });
  }
}

test("fixture Course Slides", async ({ page }) => {
  const slides = await render.loadCompiledSlides(
    join(root, course, "compiled"),
  );
  for (const slide of slides) {
    for (const stage of render.STAGES) {
      await render.prepareSlide(page, slide, stage);
      await expect(page).toHaveScreenshot([
        course,
        "screens",
        `${slide.scene}-${stage.name}.png`,
      ]);
    }
  }
});
