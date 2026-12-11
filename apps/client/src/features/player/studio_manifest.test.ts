import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { isManifest } from "./manifest";

it("accepts every compiled Studio golden manifest", () => {
  const lessons = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../engine/studio/fixtures/course/compiled/lessons",
  );
  const manifests = readdirSync(lessons, {
    encoding: "utf8",
    recursive: true,
  }).filter((file) => file.endsWith(".json"));
  expect(manifests.length).toBeGreaterThan(0);
  for (const file of manifests) {
    const manifest: unknown = JSON.parse(
      readFileSync(join(lessons, file), "utf8"),
    );
    expect(isManifest(manifest), file).toBe(true);
  }
});
