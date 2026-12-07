import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CourseMenu, type CourseMenuItem } from "./CourseMenu";

function items(over: Partial<CourseMenuItem> = {}): CourseMenuItem[] {
  return [
    { id: "share", label: "Share course", icon: "share", onSelect: vi.fn() },
    {
      id: "download",
      label: "Download library",
      icon: "download",
      onSelect: vi.fn(),
      ...over,
    },
  ];
}

describe("N1 course overflow menu", () => {
  it("is closed until the trigger is used and names the trigger", () => {
    render(<CourseMenu items={items()} />);
    const trigger = screen.getByRole("button", { name: "Course actions" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  });

  it("moves with arrow keys, closes on Escape and returns focus to the trigger", () => {
    render(<CourseMenu items={items()} />);
    const trigger = screen.getByRole("button", { name: "Course actions" });
    fireEvent.click(trigger);
    const [first, second] = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("runs the action once and closes", () => {
    const list = items();
    render(<CourseMenu items={list} />);
    fireEvent.click(screen.getByRole("button", { name: "Course actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Share course/ }));
    expect(list[0].onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows the reason for a disabled item and does not run it", () => {
    const list = items({
      disabledReason: "You are offline. Connect to download.",
    });
    render(<CourseMenu items={list} />);
    fireEvent.click(screen.getByRole("button", { name: "Course actions" }));
    const item = screen.getByRole("menuitem", { name: /Download library/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByText("You are offline. Connect to download."),
    ).toBeTruthy();
    expect(item.getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.click(item);
    expect(list[1].onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeTruthy();
  });
});
