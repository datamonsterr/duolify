// @vitest-environment node
import { readFileSync } from "node:fs";
import { parse, type Root } from "postcss";
import { describe, expect, it } from "vitest";

function declarations(css: Root, selector: string) {
  const values: Record<string, string> = {};
  css.walkRules((rule) => {
    if (rule.selectors.includes(selector)) {
      rule.walkDecls((decl) => {
        values[decl.prop] = decl.value;
      });
    }
  });
  return values;
}

describe("Notes mode tokens", () => {
  it("maps fields, filters and chips to the active dark palette", () => {
    const notes = parse(
      readFileSync(new URL("./notes.css", import.meta.url), "utf8"),
    );
    const theme = parse(
      readFileSync(
        new URL("../../../../../docs/design/theme.css", import.meta.url),
        "utf8",
      ),
    );
    const dark = declarations(theme, ':root[data-theme="dark"]');
    const light = declarations(theme, ":root");
    for (const [selector, foreground, background] of [
      [".notes-field", "--text", "--surface"],
      [".notes-filter", "--text", "--surface"],
      ['.notes-filter[aria-pressed="true"]', "--info", "--info-bg"],
      [".notes-badge", "--muted", "--raised"],
      ['.notes-badge[data-tone="success"]', "--success", "--success-bg"],
    ]) {
      expect(declarations(notes, selector)).toMatchObject({
        color: `var(${foreground})`,
        "background-color": `var(${background})`,
      });
      for (const token of [foreground, background]) {
        expect(dark[token]).toBeTruthy();
        expect(dark[token]).not.toBe(light[token]);
      }
    }
  });
});
