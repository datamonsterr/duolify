import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ track: vi.fn(), grade: vi.fn() }));
vi.mock("../../lib/analytics", () => ({ trackInteraction: mocks.track }));
vi.mock("../voice/VoiceButton", () => ({
  VoiceButton: ({ disabled }: { disabled?: boolean }) => (
    <button type="button" data-testid="voice-ptt" disabled={disabled}>
      Voice
    </button>
  ),
}));
vi.mock("./api", () => ({ gradeAnswer: mocks.grade }));
import { InteractionCard } from "./InteractionCard";
import type { Interaction } from "../player/manifest";

const ideas = [
  { id: "a", text: "Idea A" },
  { id: "b", text: "Idea B" },
];
const guess: Interaction = {
  kind: "guess_first",
  slide_id: "s1",
  checkpoint_id: "interaction-guess_first",
  prompt: "Guess?",
  choices: ["x", "y", "z"],
  answer_index: 1,
};
const explain: Interaction = {
  kind: "explain_why",
  slide_id: "s2",
  checkpoint_id: "interaction-explain_why",
  prompt: "Why?",
  key_ideas: ideas,
  model_answer: "Because A and B.",
};
const props = (card: Interaction) => ({
  card,
  courseId: "c",
  lessonId: "l",
  onResume: vi.fn(),
  onClose: vi.fn(),
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("InteractionCard", () => {
  it("lesson text keeps its own direction inside an RTL interface", () => {
    render(<InteractionCard {...props(guess)} />);
    expect(screen.getByRole("heading", { name: "Guess?" })).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(screen.getByRole("button", { name: "x" })).toHaveAttribute(
      "dir",
      "auto",
    );
    cleanup();
    const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => false,
    });
    try {
      render(<InteractionCard {...props(explain)} />);
      expect(screen.getByText("Because A and B.")).toHaveAttribute(
        "dir",
        "auto",
      );
      expect(screen.getByText("Idea A", { selector: "span" })).toHaveAttribute(
        "dir",
        "auto",
      );
    } finally {
      if (online) Object.defineProperty(navigator, "onLine", online);
      else delete (navigator as unknown as Record<string, unknown>).onLine;
    }
  });

  it("a wrong guess resumes the Slide and reports no learner text", () => {
    const p = props(guess);
    render(<InteractionCard {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "x" }));
    expect(p.onResume).toHaveBeenCalled();
    expect(screen.getByText("Let's find out")).toBeTruthy();
    expect(mocks.track).toHaveBeenCalledWith({
      event: "guess_first_answered",
      lesson_id: "l",
      correct: false,
      skipped: false,
    });
  });

  it("Skip closes a free-text card without grading", () => {
    const p = props(explain);
    render(<InteractionCard {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(p.onClose).toHaveBeenCalled();
    expect(mocks.grade).not.toHaveBeenCalled();
    expect(mocks.track).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "explain_why_submitted",
        skipped: true,
      }),
    );
  });

  it("a failed grade shows the self-check checklist and the model answer", async () => {
    mocks.grade.mockResolvedValue({ self_check: true, reason: "unavailable" });
    render(<InteractionCard {...props(explain)} />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "mine" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Check my answer" }));
    await waitFor(() => expect(screen.getByTestId("self-check")).toBeTruthy());
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByText("Because A and B.")).toBeTruthy();
    expect(mocks.track).not.toHaveBeenCalledWith(
      expect.objectContaining({ answer: expect.anything() }),
    );
  });

  it("Skip stays available while a grade is pending and a late grade is ignored", async () => {
    let finish!: (value: unknown) => void;
    mocks.grade.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const p = props(explain);
    render(<InteractionCard {...p} />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "mine" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Check my answer" }));
    const skip = screen.getByRole("button", { name: "Skip" });
    expect((skip as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(skip);
    expect(p.onClose).toHaveBeenCalledTimes(1);
    finish({
      self_check: false,
      misconception: false,
      coverage: 1,
      ideas: [
        { id: "a", status: "present" },
        { id: "b", status: "present" },
      ],
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith(
      expect.objectContaining({ skipped: true }),
    );
  });

  it("a graded answer is counted by the server only, not by the client", async () => {
    mocks.grade.mockResolvedValue({
      self_check: false,
      misconception: false,
      coverage: 0.5,
      ideas: [
        { id: "a", status: "present" },
        { id: "b", status: "absent" },
      ],
    });
    render(<InteractionCard {...props(explain)} />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "mine" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Check my answer" }));
    await waitFor(() => expect(screen.getByTestId("graded")).toBeTruthy());
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("is a real modal dialog that Escape dismisses and that returns focus to the opener", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const p = props(explain);
    const { unmount } = render(<InteractionCard {...p} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(p.onClose).toHaveBeenCalled();
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("an auto-opened card returns focus to the given fallback, not the page body", () => {
    const play = document.createElement("button");
    document.body.append(play);
    (document.activeElement as HTMLElement | null)?.blur();
    const p = props(explain);
    const { unmount } = render(
      <InteractionCard {...p} returnFocus={() => play} />,
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    unmount();
    expect(document.activeElement).toBe(play);
    play.remove();
  });

  it("the guess feedback banner also hands focus to the fallback when it closes", () => {
    const play = document.createElement("button");
    document.body.append(play);
    const p = props(guess);
    const { rerender } = render(
      <InteractionCard {...p} returnFocus={() => play} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "x" }));
    expect(document.activeElement?.textContent).toBeTruthy();
    rerender(<></>);
    expect(document.activeElement).toBe(play);
    play.remove();
  });

  it("the offline checklist also holds focus inside the dialog", () => {
    const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => false,
    });
    try {
      render(<InteractionCard {...props(explain)} />);
      expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(
        true,
      );
    } finally {
      if (online) Object.defineProperty(navigator, "onLine", online);
      else delete (navigator as unknown as Record<string, unknown>).onLine;
    }
  });

  it("keeps textarea dir=auto and places VoiceButton outside ActionFooter", () => {
    render(<InteractionCard {...props(explain)} />);
    const dialog = screen.getByRole("dialog");
    expect(screen.getByRole("textbox")).toHaveAttribute("dir", "auto");
    const voice = screen.getByTestId("voice-ptt");
    expect(dialog.contains(voice)).toBe(true);
    expect(voice.closest("[data-action-footer]")).toBeNull();
    const footer = dialog.querySelector("[data-action-footer]");
    expect(footer).not.toBeNull();
    expect(dialog.lastElementChild).toBe(footer);
  });

  it("moves focus to Continue on the guess banner and pauses its 6s dismiss on focus or hover", () => {
    vi.useFakeTimers();
    try {
      const p = props(guess);
      render(<InteractionCard {...p} />);
      fireEvent.click(screen.getByRole("button", { name: "x" }));
      expect(p.onResume).toHaveBeenCalledTimes(1);
      const banner = screen.getByRole("status");
      const cont = screen.getByRole("button", { name: "Continue" });
      expect(document.activeElement).toBe(cont);

      act(() => {
        vi.advanceTimersByTime(6500);
      });
      expect(p.onClose).not.toHaveBeenCalled();

      fireEvent.mouseEnter(banner);
      fireEvent.blur(cont);
      act(() => {
        vi.advanceTimersByTime(6500);
      });
      expect(p.onClose).not.toHaveBeenCalled();

      fireEvent.mouseLeave(banner);
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(p.onClose).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(p.onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps one persistent status region, drops duplicate checking status, and focuses the result status", async () => {
    let finish!: (value: unknown) => void;
    mocks.grade.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<InteractionCard {...props(explain)} />);

    const statusesBefore = screen.getAllByRole("status");
    expect(statusesBefore).toHaveLength(1);
    const liveRegion = statusesBefore[0];
    expect(liveRegion.textContent).toBe("");

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "mine" },
    });
    const submit = screen.getByRole("button", { name: "Check my answer" });
    submit.focus();
    fireEvent.click(submit);

    expect(screen.getAllByRole("status")).toEqual([liveRegion]);
    expect(screen.queryByText("Checking your answer…")).toBeNull();

    await act(async () => {
      finish({
        self_check: false,
        misconception: false,
        coverage: 0.5,
        ideas: [
          { id: "a", status: "present" },
          { id: "b", status: "absent" },
        ],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId("graded")).toBeTruthy());
    expect(screen.getAllByRole("status")).toEqual([liveRegion]);
    expect(liveRegion.textContent).toBe("You covered 1 of 2 key ideas.");
    expect(document.activeElement).toBe(liveRegion);

    const items = screen.getByTestId("graded").querySelectorAll("li");
    const firstLabel = items[0].querySelector(".interaction-status");
    const secondLabel = items[1].querySelector(".interaction-status");
    expect(firstLabel?.textContent).toBe("Covered");
    expect(secondLabel?.textContent).toBe("Not yet");
    expect(firstLabel?.nextElementSibling?.textContent).toBe("Idea A");
    expect(secondLabel?.nextElementSibling?.textContent).toBe("Idea B");
  });
});
