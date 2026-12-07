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

it("rejects literal fallbacks, Tailwind arbitrary values and local custom properties", () => {
  const root = fixture({
    "src/Fallback.tsx": `export const A = ({ color, size }: { color?: string; size?: number }) => <i style={{ color: color || "#ff0000", fontSize: size ?? 13, borderRadius: (size && "7px") || "var(--radius-sm)" }} />;`,
    "src/Tailwind.tsx": `export const B = () => <i className="p-2 bg-[#ff0000] text-[13px] rounded-[7px] shadow-[0_2px_4px_#000] hover:border-[rgb(1,2,3)]" />;`,
    "src/local.css": `.card {
  --local-size: 13px;
  --local-radius: 7px;
  --local-shadow: 0 2px 4px var(--line);
  --local-gap: 13px;
  --indirect: var(--local-size);
  font-size: var(--indirect);
  border-radius: var(--local-radius);
  box-shadow: var(--local-shadow);
  padding: var(--local-gap);
}`,
    "src/Local.tsx": `export const C = () => <i style={{ "--inline-radius": "9px" } as never} className="inline" />;`,
    "src/inline.css": ".inline { border-radius: var(--inline-radius); }",
  });
  const errors = lintStyles(root, {}).join("\n");
  expect(errors).toMatch(/src\/Fallback\.tsx:1.*color: #ff0000/);
  expect(errors).toMatch(/src\/Fallback\.tsx:1.*font-size: 13px/);
  expect(errors).toMatch(/src\/Fallback\.tsx:1.*border-radius: 7px/);
  expect(errors).toMatch(/src\/Tailwind\.tsx:1.*#ff0000/);
  expect(errors).toMatch(/src\/Tailwind\.tsx:1.*13px/);
  expect(errors).toMatch(/src\/Tailwind\.tsx:1.*7px/);
  expect(errors).toMatch(/src\/Tailwind\.tsx:1.*2px/);
  expect(errors).toMatch(/src\/Tailwind\.tsx:1.*rgb\(1,2,3\)/);
  expect(errors).toMatch(/src\/local\.css:2.*--local-size: 13px/);
  expect(errors).toMatch(/src\/local\.css:3.*--local-radius: 7px/);
  expect(errors).toMatch(/src\/local\.css:4.*--local-shadow/);
  expect(errors).not.toMatch(/--local-gap/);
  expect(errors).not.toMatch(/p-2/);
  expect(errors).toMatch(/src\/Local\.tsx:1.*--inline-radius: 9px/);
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
