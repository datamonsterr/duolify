import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import tokens from "../../../../../docs/design/tokens.json";
import { contrast, parseHex } from "../lesson-player/immersive/contrast";
import { StatTile, statTilePairs, type StatTileTone } from "./StatTile";

const tones: StatTileTone[] = ["xp", "streak", "info"];

describe("N3 stat tile", () => {
  it.each(tones)(
    "renders a %s tile with a label, a value and an icon",
    (tone) => {
      render(
        <StatTile
          tone={tone}
          label="Label"
          value="42"
          icon={<svg data-testid="icon" aria-hidden="true" />}
        />,
      );
      const tile = screen.getByText("Label").closest("[data-stat-tile]");
      expect(tile).toHaveAttribute("data-stat-tile", tone);
      expect(tile).toHaveTextContent("Label");
      expect(tile).toHaveTextContent("42");
      expect(screen.getByTestId("icon")).toBeInTheDocument();
    },
  );

  it("keeps the value a single text node so it can be read as one figure", () => {
    render(<StatTile tone="xp" label="Total XP" value="+15 XP" />);
    expect(screen.getByText("+15 XP")).toBeInTheDocument();
  });

  for (const mode of ["light", "dark"] as const) {
    const colors = tokens.color[mode] as Record<
      string,
      { $value: { hex: string } }
    >;
    for (const tone of tones) {
      for (const [part, [fg, bg]] of Object.entries(statTilePairs[tone])) {
        it(`${tone} ${part} keeps 4.5:1 (${fg} on ${bg}) in ${mode}`, () => {
          expect(
            contrast(
              parseHex(colors[fg].$value.hex),
              parseHex(colors[bg].$value.hex),
            ),
          ).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});
