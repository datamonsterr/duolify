import { readFileSync } from "node:fs";
import postcss from "postcss";
import { expect, it } from "vitest";

const theme = postcss.parse(
  readFileSync("../../docs/design/theme.css", "utf8"),
);

it("resolves each motion duration to duration.none for both reduced-motion sources", () => {
  const tokensFor = (selector: string, media?: string) => {
    const tokens = new Map<string, string>();
    theme.walkRules(selector, (rule) => {
      const query =
        rule.parent?.type === "atrule" ? rule.parent.params : undefined;
      if (query === media) {
        rule.walkDecls(/^--duration-/, (declaration) => {
          tokens.set(declaration.prop, declaration.value);
        });
      }
    });
    return tokens;
  };
  expect(tokensFor(":root").get("--duration-none")).toBe("0ms");
  for (const tokens of [
    tokensFor(":root", "(prefers-reduced-motion: reduce)"),
    tokensFor(':root[data-motion="reduce"]'),
  ]) {
    for (const duration of ["press", "fast", "normal", "slow"]) {
      expect(tokens.get(`--duration-${duration}`)).toBe(
        tokensFor(":root").get("--duration-none"),
      );
    }
  }
});
