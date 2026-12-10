import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { LessonTest, type QuestionItem, type AnswerResult } from "./LessonTest";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { en, loadArabic } from "../design/localization/messages";
import { ar } from "../design/localization/messages.ar";

const review: QuestionItem = {
  question_id: "r1",
  topic_id: "top-stars",
  kind: "review",
  prompt: "What shines in the night sky?",
  choices: ["Stars", "Clouds"],
};
const own: QuestionItem = {
  question_id: "q1",
  topic_id: "top-orbits",
  prompt: "What shape are orbits?",
  choices: ["Circles", "Ellipses"],
};

describe("Non-gating review questions", () => {
  it("labels a review question, keeps it out of pass progress and shows the explanation when wrong", async () => {
    const onAnswer = vi.fn(async (): Promise<AnswerResult> => ({
      correct: false,
      passed: false,
      answer_index: 0,
      explanation: "Stars shine bright.",
      resolved_topics: 0,
      total_topics: 1,
      retry_queue_count: 0,
    }));
    render(
      <LessonTest
        lessonId="lesson-3"
        questions={[review, own]}
        onPass={vi.fn()}
        onAnswer={onAnswer}
      />,
    );
    // Progress counts only the Lesson's own topics.
    expect(
      screen.getByRole("progressbar", { name: "Test progress" }),
    ).toHaveAttribute("aria-valuenow", "0");
    expect(screen.getByText("Review")).toBeDefined();
    const label = document.querySelector<HTMLElement>("[data-review-label]")!;
    expect(label.getAttribute("title")).toBeNull();
    expect(label).toHaveClass("lt-review-tag");
    expect(label.getAttribute("style")).toBeNull();
    const h2 = screen.getByRole("heading", { level: 2 });
    const noteId = h2.getAttribute("aria-describedby")!;
    expect(document.getElementById(noteId)?.textContent).toBe(
      en["lt.review_note"],
    );
    expect(document.querySelector("legend")?.style.left).not.toBe("-9999px");
    expect(screen.queryByText(/Retry variant/)).toBeNull();

    fireEvent.click(screen.getByLabelText("Clouds"));
    fireEvent.click(screen.getByRole("button", { name: /Check/i }));
    await waitFor(() =>
      expect(screen.getByText(/Not quite — here's why/i)).toBeDefined(),
    );
    expect(screen.getByText("Stars shine bright.")).toBeDefined();
    expect(screen.getByText("No effect on passing.")).toBeDefined();
    expect(
      screen.getByRole("progressbar", { name: "Test progress" }),
    ).toHaveAttribute("aria-valuenow", "0");

    // Not a retry: the next question is the Lesson's own, with no review label.
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await waitFor(() =>
      expect(screen.getByText("What shape are orbits?")).toBeDefined(),
    );
    expect(screen.queryByText("Review")).toBeNull();
  });

  it("does not advance local progress for a review question without a server", async () => {
    render(
      <LessonTest
        lessonId="lesson-3"
        questions={[review, own]}
        onPass={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText("Stars"));
    fireEvent.click(screen.getByRole("button", { name: /Check/i }));
    await waitFor(() => expect(screen.getByText("Correct!")).toBeDefined());
    expect(
      screen.getByRole("progressbar", { name: "Test progress" }),
    ).toHaveAttribute("aria-valuenow", "0");
  });

  it("shows the Review label in Arabic", async () => {
    await loadArabic();
    render(
      <UiPreferencesProvider initialPreferences={{ locale: "ar" }}>
        <LessonTest
          lessonId="lesson-3"
          questions={[review, own]}
          onPass={vi.fn()}
        />
      </UiPreferencesProvider>,
    );
    const label = document.querySelector("[data-review-label]");
    expect(label?.textContent).toBe(ar["lt.review_label"]);
    expect(ar["lt.review_label"]).not.toBe(en["lt.review_label"]);
  });
});
