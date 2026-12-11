import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BuilderFixture } from "../../../test/builder-layout.fixture";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => vi.unstubAllGlobals());

it("contains sheet focus, switches tabs by keyboard, and restores the progress trigger", async () => {
  render(<BuilderFixture />);
  const trigger = screen.getByRole("button", {
    name: "Open checkpoints and preview",
  });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", {
    name: "Checkpoints and preview",
  });
  const checkpoints = screen.getByRole("tab", { name: "Checkpoints 2/10" });
  checkpoints.focus();
  fireEvent.keyDown(checkpoints, { key: "ArrowRight" });
  expect(screen.getByRole("tab", { name: "Preview Draft" })).toHaveFocus();
  expect(screen.getByRole("tabpanel", { name: "Preview Draft" })).toBeVisible();
  const last = screen.getByRole("button", { name: "Play preview" });
  last.focus();
  fireEvent.keyDown(dialog, { key: "Tab" });
  expect(
    screen.getByRole("button", { name: "Close Checkpoints and preview" }),
  ).toHaveFocus();
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("persists panel and rail state per viewer and opens a rail destination", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const view = render(<BuilderFixture viewerId="alice" />);
  fireEvent.click(screen.getByRole("button", { name: "Checkpoints 2/10" }));
  fireEvent.click(screen.getByRole("button", { name: "Collapse side panel" }));
  view.rerender(<BuilderFixture viewerId="bob" />);
  expect(
    screen.getByRole("button", { name: "Checkpoints 2/10" }),
  ).toHaveAttribute("aria-expanded", "true");
  view.rerender(<BuilderFixture viewerId="alice" />);
  fireEvent.click(screen.getByRole("button", { name: "Open checkpoints" }));
  expect(
    screen.getByRole("button", { name: "Checkpoints 2/10" }),
  ).toHaveAttribute("aria-expanded", "true");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Checkpoints 2/10" }),
    ).toHaveFocus(),
  );
});
