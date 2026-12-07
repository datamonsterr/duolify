// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { lintStyles } from "./style-lint.ts";

const roots: string[] = [];

function fixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "style-lint-"));
  roots.push(root);
  for (const [name, contents] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, contents);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

it("rejects new colors, font sizes, radii and shadows in CSS and JSX", () => {
  const root = fixture({
    "src/view.css": `.example {
  color: var(--text, #456);
  font-size: clamp(1rem, 3vw, 2rem);
  border-start-start-radius: 7px;
  box-shadow: 0 2px 10px rgba(0,0,0,.4);
  background: linear-gradient(rebeccapurple, var(--surface));
  filter: drop-shadow(0 2px 4px var(--line));
}`,
    "src/View.tsx": `export const View = () => <svg fill="hsl(0 100% 50%)" style={{ color: "red", fontSize: 13, borderRadius: "5px", textShadow: "0 1px 4px var(--line)" }} />;`,
  });
  const errors = lintStyles(root, {}).join("\n");
  for (const property of [
    "color",
    "font-size",
    "border-start-start-radius",
    "box-shadow",
    "background",
    "filter",
  ]) {
    expect(errors).toMatch(new RegExp(`src/view\\.css:\\d+.*${property}:`));
  }
  for (const property of [
    "fill",
    "color",
    "font-size",
    "border-radius",
    "text-shadow",
  ]) {
    expect(errors).toMatch(new RegExp(`src/View\\.tsx:1.*${property}:`));
  }
});

it("allows tokens, ignores test fixtures, and does not grow existing exceptions", () => {
  const root = fixture({
    "src/view.css": `.first { color: #fff; }
.second { color: #fff; }
.third { color: #eee; }
.tokenized {
  background: var(--surface);
  border-radius: 0 var(--radius-sm);
  font-size: var(--font-size-body);
  box-shadow: 0 var(--size-press-depth) 0 var(--line);
  outline-color: currentColor;
  mask-image: url(#face);
}`,
    "src/View.test.tsx": '<i style={{ color: "#fff" }} />',
    "docs/design/theme.css": ":root { --surface: #fff; }",
  });
  expect(lintStyles(root, { "src/view.css": ["color: #fff"] })).toEqual([
    expect.stringMatching(/src\/view\.css:2.*color: #fff/),
    expect.stringMatching(/src\/view\.css:3.*color: #eee/),
  ]);
});
