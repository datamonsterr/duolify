import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { Icon, type IconName } from "./Icon";

it("uses icons instead of emoji or standalone icon glyphs in production TSX", () => {
  const source = resolve("src");
  const glyphs =
    /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u20e3▶✓➤✦]/gu;
  const violations = readdirSync(source, { encoding: "utf8", recursive: true })
    .filter(
      (file) => file.endsWith(".tsx") && !/\.(test|spec)\.tsx$/.test(file),
    )
    .flatMap((file) => {
      const matches = readFileSync(resolve(source, file), "utf8").match(glyphs);
      return matches ? [`${file}: ${matches.join(" ")}`] : [];
    });
  expect(violations).toEqual([]);
});

it("renders the shared replacements without overriding the parent accessible name", () => {
  const names: IconName[] = [
    "play",
    "check",
    "send",
    "sparkle",
    "hourglass",
    "bookmark",
    "flag",
    "note",
    "microphone",
    "stop",
    "previous",
    "pause",
    "next",
    "menu",
    "star",
  ];
  const { container, getByRole } = render(
    <button aria-label="Play lesson">
      {names.map((name) => (
        <Icon key={name} name={name} />
      ))}
    </button>,
  );
  expect(getByRole("button", { name: "Play lesson" })).toBeInTheDocument();
  for (const name of names) {
    const icon = container.querySelector(`[data-icon="${name}"]`);
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon?.querySelector("path")?.getAttribute("d")).toBeTruthy();
  }
});

function stylesheets() {
  const source = resolve("src");
  return readdirSync(source, { encoding: "utf8", recursive: true })
    .filter((file) => file.endsWith(".css"))
    .map(
      (file) => [file, readFileSync(resolve(source, file), "utf8")] as const,
    );
}

it("keeps recovery surfaces on tokens without literal fallbacks", () => {
  const styles = readFileSync(resolve("src/styles.css"), "utf8");
  const blocks = styles.match(
    /\.(?:stage-recovery|recovery-actions)[^{]*\{[^}]*\}/g,
  );
  expect(blocks?.length).toBeGreaterThan(0);
  for (const block of blocks ?? []) {
    expect(block).not.toMatch(/var\(\s*--[\w-]+\s*,/);
    expect(block).not.toMatch(/min-height:\s*\d/);
  }
});

it("has no stray tokens after a var() value", () => {
  const stray = stylesheets().flatMap(([file, css]) =>
    [
      ...css.matchAll(
        /^\s*(?:background(?:-color)?|color):\s*(var\([^)]*\)\s+[0-9a-z]+);/gim,
      ),
    ].map((match) => `${file}: ${match[1]}`),
  );
  expect(stray).toEqual([]);
});

it("keeps the setup fallback banner warning fill", () => {
  const css = readFileSync(
    resolve("src/features/accounts/setup-chat.css"),
    "utf8",
  );
  const block = css.match(/\.setup-fallback-banner\s*\{[^}]*\}/)?.[0] ?? "";
  expect(block).toMatch(/background:\s*var\(--warning-bg\);/);
});

it("keeps the disabled cursor default low specificity so component cursors win", () => {
  const css = readFileSync(resolve("src/styles.css"), "utf8");
  const rule = css.match(/[^{}]*\{[^}]*cursor:\s*default;[^}]*\}/g) ?? [];
  const disabledRule = rule.find((block) => /aria-disabled="true"/.test(block));
  expect(disabledRule).toBeDefined();
  expect(disabledRule).toMatch(/^\s*button:where\(/);
});
