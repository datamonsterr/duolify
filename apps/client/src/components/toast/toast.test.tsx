import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastHost, resetToasts, showToast } from ".";

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  act(() => resetToasts());
  vi.useRealTimers();
});

describe("toast", () => {
  it("drops a skipIfBusy coach mark while another toast shows, shows it when idle", () => {
    render(<ToastHost />);
    act(() => void showToast({ message: "Saved" }));
    act(() => void showToast({ message: "Tip", skipIfBusy: true }));
    act(() => void vi.advanceTimersByTime(4100));
    expect(screen.queryByText("Tip")).toBeNull();
    act(() => void showToast({ message: "Tip", skipIfBusy: true }));
    expect(screen.getByText("Tip")).toBeTruthy();
  });

  it("shows one at a time and queues the rest, auto-dismissing after about 4 s", () => {
    render(<ToastHost />);
    act(() => {
      showToast({ message: "First" });
      showToast({ message: "Second" });
    });
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.queryByText("Second")).toBeNull();
    act(() => void vi.advanceTimersByTime(4100));
    expect(screen.getByText("Second")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(4100));
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("dismisses on tap and runs the single action", () => {
    const onAction = vi.fn();
    render(<ToastHost />);
    act(
      () =>
        void showToast({
          message: "Saved",
          action: { label: "Undo", onAction },
        }),
    );
    fireEvent.click(screen.getByTestId("toast-action"));
    expect(onAction).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("toast")).toBeNull();
    act(() => void showToast({ message: "Tap me" }));
    fireEvent.click(screen.getByTestId("toast-dismiss"));
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("is polite, assertive for errors, and does not take focus", () => {
    render(<ToastHost />);
    const host = screen.getByTestId("toast-host");
    expect(host.getAttribute("aria-live")).toBe("polite");
    const before = document.activeElement;
    act(() => void showToast({ message: "Broke", tone: "error" }));
    expect(host.getAttribute("aria-live")).toBe("assertive");
    expect(document.activeElement).toBe(before);
  });

  it("replaces a toast with the same id", () => {
    render(<ToastHost />);
    act(() => {
      showToast({ id: "a", message: "One" });
      showToast({ id: "a", message: "Two" });
    });
    expect(screen.getByText("Two")).toBeTruthy();
  });
});

describe("toast placement", () => {
  it("sits at the top by default and above a sticky footer when bottom", () => {
    const { rerender } = render(<ToastHost />);
    expect(screen.getByTestId("toast-host").dataset.placement).toBe("top");
    rerender(<ToastHost placement="bottom" />);
    expect(screen.getByTestId("toast-host").dataset.placement).toBe("bottom");
  });

  it("queues a second bottom toast behind the first, undo still reachable", () => {
    const onAction = vi.fn();
    render(<ToastHost placement="bottom" />);
    act(() => {
      showToast({
        id: "bookmark",
        message: "Slide bookmarked",
        action: { label: "Undo", onAction },
      });
      showToast({ message: "Other" });
    });
    expect(screen.getByRole("status")).toHaveTextContent("Slide bookmarked");
    expect(screen.queryByText("Other")).toBeNull();
    fireEvent.click(screen.getByTestId("toast-action"));
    expect(onAction).toHaveBeenCalledOnce();
    expect(screen.getByText("Other")).toBeTruthy();
  });
});
