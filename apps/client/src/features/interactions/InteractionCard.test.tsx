import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ track: vi.fn(), grade: vi.fn() }));
vi.mock("../../lib/analytics", () => ({ trackInteraction: mocks.track }));
vi.mock("../voice/VoiceButton", () => ({ VoiceButton: () => null }));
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
});
