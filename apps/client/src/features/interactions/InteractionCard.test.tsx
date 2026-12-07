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
});
