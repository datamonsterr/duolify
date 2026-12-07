import { render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { QuickNotePanel } from "./QuickNotePanel";

afterEach(() => localStorage.clear());

it("Quick note sheet: labelled textarea, Enrich with AI estimate, one primary, no inline colours", () => {
  const { container } = render(
    <QuickNotePanel
      open
      onClose={() => {}}
      context={{
        source: "slide",
        courseId: "astronomy",
        lessonId: "sky",
        slideId: 1,
        slideTitle: "Slide 2 · Why the sky changes",
      }}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Your note" })).toBeTruthy();
  expect(
    screen.getByRole("checkbox", { name: /Enrich with AI · 2 credits/ }),
  ).toBeTruthy();
  const primaries = container.querySelectorAll(".duo-button.primary");
  expect(primaries).toHaveLength(1);
  expect(primaries[0].textContent).toBe("Save quick note");
  // Dark mode: colours come from theme tokens, never from inline hex.
  for (const el of container.querySelectorAll("[style]"))
    expect(el.getAttribute("style")).not.toMatch(/#[0-9a-f]{3,8}/i);
  expect(screen.getByText("Slide 2 · Why the sky changes")).toBeTruthy();
});
