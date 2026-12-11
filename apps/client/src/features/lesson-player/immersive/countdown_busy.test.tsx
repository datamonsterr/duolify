import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("../../../lib/analytics", async (orig) => ({
  ...(await orig<object>()),
  trackImmersive: vi.fn(),
}));
import ImmersiveLayer from "./ImmersiveLayer";
import { AUTO_HIDE_MS } from "./autohide";
import { ImmersiveExtensionsContext } from "./extensions";
import type { ImmersiveActions, ImmersiveView } from "./types";

const view: ImmersiveView = {
  title: "T",
  lessonId: "l",
  courseId: "c",
  index: 0,
  slides: [
    { id: "a", label: "A", durationMs: 1000 },
    { id: "b", label: "B", durationMs: 1000 },
  ],
  playing: false,
  ended: true,
  timeMs: 1000,
  durationMs: 1000,
  rate: 1,
  captions: false,
  muted: false,
  bookmarked: false,
  autoAdvance: true,
  fullscreenOnRotate: false,
  failed: false,
  disabled: false,
  offline: false,
  reducedMotion: true,
  caption: "",
};
const actions = Object.fromEntries(
  [
    "toggle",
    "pause",
    "previous",
    "next",
    "goTo",
    "replay",
    "cycleSpeed",
    "toggleCaptions",
    "toggleMute",
    "toggleBookmark",
    "setAutoAdvance",
    "setFullscreenOnRotate",
    "exit",
  ].map((k) => [k, vi.fn()]),
) as unknown as ImmersiveActions;

describe("end-of-slide countdown", () => {
  it("shows while idle and stays away while a note, question or selection is open", () => {
    const idle = render(
      <ImmersiveLayer
        view={view}
        actions={actions}
        lastSlide={false}
        lessonId="l"
      />,
    );
    expect(screen.queryByTestId("immersive-countdown")).not.toBeNull();
    idle.unmount();
    render(
      <ImmersiveExtensionsContext.Provider value={{ busy: true }}>
        <ImmersiveLayer
          view={view}
          actions={actions}
          lastSlide={false}
          lessonId="l"
        />
      </ImmersiveExtensionsContext.Provider>,
    );
    expect(screen.queryByTestId("immersive-countdown")).toBeNull();
  });
});

describe("end-of-slide countdown with an interaction card", () => {
  it("is suspended while a card is open, so autoplay cannot discard the answer", () => {
    render(
      <ImmersiveLayer
        view={{ ...view, cardOpen: true }}
        actions={actions}
        lastSlide={false}
        lessonId="l"
      />,
    );
    expect(screen.queryByTestId("immersive-countdown")).toBeNull();
  });
});

describe("Tab handling while the controls are hidden", () => {
  it("steals Tab to show the controls, but never inside the answer panel or notes", () => {
    vi.useFakeTimers();
    try {
      render(
        <ImmersiveLayer
          view={{ ...view, playing: true, ended: false, timeMs: 0 }}
          actions={actions}
          lastSlide={false}
          lessonId="l"
        />,
      );
      act(() => void vi.advanceTimersByTime(AUTO_HIDE_MS + 500));
      const panel = document.createElement("div");
      panel.className = "imm-answer-ui";
      const field = document.createElement("textarea");
      panel.append(field);
      document.body.append(panel);
      const tab = (target: Element) => {
        const ev = new KeyboardEvent("keydown", {
          key: "Tab",
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(ev);
        return ev.defaultPrevented;
      };
      expect(tab(field)).toBe(false);
      expect(tab(document.body)).toBe(true);
      panel.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});
