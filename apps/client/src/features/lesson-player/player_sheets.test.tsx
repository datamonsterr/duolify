import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StrictMode, useState } from "react";
import { ResponsivePanel, sheetBelow75rem } from "../shell/AdaptiveLayouts";

function media(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({
      matches: q === sheetBelow75rem ? matches : false,
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}
function Harness({ mountOnOpen = false }: { mountOnOpen?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button onClick={() => setOpen(true)}>Open sheet</button>
      <button>Behind</button>
      {(!mountOnOpen || open) && (
        <ResponsivePanel
          title="Transcript"
          open={open}
          onClose={() => setOpen(false)}
          sheetQuery={sheetBelow75rem}
        >
          <button>Inside</button>
        </ResponsivePanel>
      )}
    </div>
  );
}
beforeEach(() => media(true));
afterEach(() => vi.unstubAllGlobals());

it("below 75rem the panel is a modal sheet: dialog, trapped focus, rest inert", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Open sheet" }));
  const dialog = screen.getByRole("dialog", { name: "Transcript" });
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(
    screen
      .getByRole("button", { name: "Behind", hidden: true })
      .closest("[inert]"),
  ).not.toBeNull();
  expect(dialog.contains(document.activeElement)).toBe(true);
});

it("Escape closes the sheet and restores focus to its opener", async () => {
  render(<Harness />);
  const opener = screen.getByRole("button", { name: "Open sheet" });
  opener.focus();
  fireEvent.click(opener);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await Promise.resolve();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("restores the opener when a sheet mounts already open in Strict Mode", async () => {
  render(
    <StrictMode>
      <Harness mountOnOpen />
    </StrictMode>,
  );
  const opener = screen.getByRole("button", { name: "Open sheet" });
  opener.focus();
  fireEvent.click(opener);
  await Promise.resolve();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await Promise.resolve();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("from 75rem the panel stays a docked region, not a modal", () => {
  media(false);
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Open sheet" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("region", { name: "Transcript" })).toBeTruthy();
});
