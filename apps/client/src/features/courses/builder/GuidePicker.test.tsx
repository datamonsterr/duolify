import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GuidePicker } from "./GuidePicker";
import type { CharacterRecord } from "../../characters/library";

const record = (id: string, name: string, version = 1): CharacterRecord =>
  ({
    id,
    version,
    spec: { info: { name } },
    document: { info: { name } },
  }) as unknown as CharacterRecord;

const owned = [record("c-1", "Ada")];
vi.mock("../../characters/ownCharacters", () => ({
  useOwnCharacters: () => owned,
  resetMascotCharacters: vi.fn(),
}));
// The creation chat has its own tests; here it only has to save and close.
vi.mock("../../characters/GuidedCharacterCreate", () => ({
  GuidedCharacterCreate: ({
    onSaved,
    onClose,
  }: {
    onSaved: (r: CharacterRecord) => void;
    onClose: () => void;
  }) => (
    <section aria-label="Create a character">
      <button
        type="button"
        onClick={() =>
          onSaved({
            id: "c-new",
            version: 1,
            spec: { info: { name: "Nova" } },
            document: { info: { name: "Nova" } },
          } as unknown as CharacterRecord)
        }
      >
        Save character
      </button>
      <button type="button" onClick={onClose}>
        Cancel creation
      </button>
    </section>
  ),
}));

describe("guide picker", () => {
  it("inline_character_returns_saved_selection", () => {
    const onSelect = vi.fn();
    render(<GuidePicker sessionId="s" selected="c-1" onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: /Ada/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: /Create one/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save character" }));
    expect(onSelect).toHaveBeenLastCalledWith("c-new");
    // The new Character is listed beside the owned ones; cancel keeps the picker and the brief.
    expect(screen.getByRole("button", { name: /Nova/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel creation" }));
    expect(screen.queryByLabelText("Create a character")).toBeNull();
    expect(screen.getByRole("button", { name: /Ada/ })).toBeInTheDocument();
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("explicit_none_uses_plain_narration", () => {
    const onSelect = vi.fn();
    render(<GuidePicker sessionId="s" selected="c-1" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: /No character/ }));
    expect(onSelect).toHaveBeenCalledWith(null);
  });
});
