// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import legacyActionRows from "./legacy-action-rows.json";

function customActionRows(css: string, file: string) {
  const rows = new Set<string>();
  parse(css, { from: file }).walkRules((rule) => {
    const flex = rule.nodes.some(
      (node) =>
        node.type === "decl" &&
        node.prop === "display" &&
        /^(?:inline-)?flex$|^(?:inline|block)\s+flex$/i.test(node.value),
    );
    const gap = rule.nodes.some(
      (node) =>
        node.type === "decl" && /^(?:(?:row|column)-)?gap$/i.test(node.prop),
    );
    if (!flex || !gap) return;

    for (const [, className] of rule.selector.matchAll(
      /\.([\w-]+-(?:actions|toolbar))(?![\w-])/g,
    )) {
      rows.add(`${file}:${className}`);
    }
  });
  return [...rows];
}

describe("shared action row CSS", () => {
  it("finds flex and gap together in action and toolbar selectors inside media rules", () => {
    const css = `
      @media (width < 48rem) {
        .example-actions, .example-toolbar { display: inline-flex; column-gap: var(--space-2); }
      }
      .example-actions-extra { display: flex; gap: var(--space-2); }
      .grid-actions { display: grid; gap: var(--space-2); }
      .ungapped-toolbar { display: flex; }
      /* .comment-actions { display: flex; gap: var(--space-2); } */
    `;
    expect(customActionRows(css, "example.css")).toEqual([
      "example.css:example-actions",
      "example.css:example-toolbar",
    ]);
  });

  it("uses ActionBar, PageHeader, or Cluster for new action rows. The allowlist may only shrink", () => {
    const src = join(__dirname, "../../..");
    const files = readdirSync(src, {
      recursive: true,
      encoding: "utf8",
    }).filter(
      (file) =>
        file.endsWith(".css") && !file.startsWith("features/design/layout/"),
    );
    const allowed = new Set(legacyActionRows);
    const newRows = files
      .flatMap((file) =>
        customActionRows(readFileSync(join(src, file), "utf8"), file),
      )
      .filter((row) => !allowed.has(row))
      .sort();

    expect(
      newRows,
      "Use a layout primitive. The legacy action row allowlist may only shrink.",
    ).toEqual([]);
  });
});
