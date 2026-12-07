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
