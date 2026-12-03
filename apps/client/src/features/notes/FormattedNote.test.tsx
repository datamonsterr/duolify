import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FormattedNote } from "./FormattedNote";

describe("FormattedNote", () => {
  it("renders lines starting with '- ' or '* ' as a ul/li list without literal bullets", () => {
    const onToggle = vi.fn();
    render(
      <FormattedNote
        note={{
          id: "n",
          title: "Channels",
          formatted_body: "- Blocks sender.\n* Needs a receiver.",
        }}
        showOriginal={false}
        onToggle={onToggle}
      />,
    );
    expect(screen.getByText("Channels").getAttribute("dir")).toBe("auto");
    expect(
      screen
        .getByTestId("note-formatted")
        .querySelector(".note-formatted-body")
        ?.getAttribute("dir"),
    ).toBe("auto");
    const card = screen.getByTestId("note-formatted");
    expect(card.className).toContain("note-card");
    const list = within(card).getByRole("list");
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "Blocks sender.",
      "Needs a receiver.",
    ]);
    expect(card.textContent).not.toContain("- Blocks");
    expect(card.textContent).not.toContain("* Needs");
    fireEvent.click(screen.getByRole("button", { name: "Show original" }));
    expect(onToggle).toHaveBeenCalled();
  });

  it("renders non-list text as plain paragraphs and handles mixed paragraphs and lists", () => {
    const { rerender } = render(
      <FormattedNote
        note={{
          id: "n",
          title: "Channels",
          formatted_body: "First paragraph.\n\nSecond paragraph.",
        }}
        showOriginal={false}
        onToggle={() => undefined}
      />,
    );
    const card = screen.getByTestId("note-formatted");
    expect(within(card).queryByRole("list")).toBeNull();
    expect(screen.getByText("First paragraph.")).toBeTruthy();
    expect(screen.getByText("Second paragraph.")).toBeTruthy();

    rerender(
      <FormattedNote
        note={{
          id: "n",
          title: "Channels",
          formatted_body: "Intro:\n- Point A\n* Point B\nOutro.",
        }}
        showOriginal={false}
        onToggle={() => undefined}
      />,
    );
    expect(screen.getByText("Intro:")).toBeTruthy();
    expect(screen.getByText("Outro.")).toBeTruthy();
    const items = within(card).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["Point A", "Point B"]);
  });

  it("offers Hide original while the original shows, and renders nothing for a raw note", () => {
    const { rerender, container } = render(
      <FormattedNote
        note={{ id: "n", title: "T", formatted_body: "B" }}
        showOriginal
        onToggle={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "Hide original" })).toBeTruthy();
    rerender(
      <FormattedNote
        note={{ id: "n" }}
        showOriginal={false}
        onToggle={() => undefined}
      />,
    );
    expect(container.innerHTML).toBe("");
  });
});
