import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
import process from "node:process";

export default defineConfig({
  testDir: "./scripts/studio",
  testMatch: "**/studio-screenshots.visual.ts",
  snapshotPathTemplate: resolve(import.meta.dirname, "../../{arg}{ext}"),
  outputDir: process.env.QA_SCRATCH_DIR
    ? resolve(process.env.QA_SCRATCH_DIR, "studio-screenshots")
    : undefined,
  workers: 1,
  timeout: 180_000,
  expect: {
    toHaveScreenshot: {
      animations: "allow",
      threshold: 0.15,
      maxDiffPixelRatio: 0.001,
    },
  },
  use: {
    browserName: "chromium",
    deviceScaleFactor: 1,
    // Use grayscale glyph edges regardless of the host's LCD subpixel order.
    launchOptions: { args: ["--disable-lcd-text"] },
  },
});
