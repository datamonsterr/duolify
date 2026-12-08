import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setConfidenceTapEnabledForTest } from "../../lib/features";
import { LessonTest } from "./LessonTest";

afterEach(() => {
  setConfidenceTapEnabledForTest(null);
  vi.restoreAllMocks();
});

describe("confidence tap on LessonTest", () => {
  const questions = [
    {
      question_id: "q1",
      topic_id: "top-stars",
      prompt: "What powers stars?",
      choices: ["Fusion", "Reflection"],
    },
  ];

  it("renders Sure, Think so, Guess and records none when skipped", async () => {
    setConfidenceTapEnabledForTest(true);
    const received: Array<{
      id: string;
      choice: number;
      op?: string;
      conf?: string;
    }> = [];
    const onAnswer = (
      id: string,
      choice: number,
      op?: string,
      conf?: string,
    ) => {
      received.push({ id, choice, op, conf });
      return Promise.resolve({
        correct: true,
        answer_index: 0,
        explanation: "Stars shine by fusion.",
        resolved_topics: 1,
        total_topics: 1,
        retry_queue_count: 0,
        passed: true,
      });
    };

    render(
      <LessonTest
        lessonId="l1"
        courseId="c1"
        questions={questions}
        onPass={vi.fn()}
        onAnswer={onAnswer}
      />,
    );

    expect(screen.getByRole("button", { name: "Sure" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Think so" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guess" })).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Fusion"));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));

    await waitFor(() => expect(received).toHaveLength(1));
    expect(received[0].conf).toBe("none");
  });

  it("highlights Surprise correction when Sure is wrong and keeps retry confidence optional", async () => {
    setConfidenceTapEnabledForTest(true);
    const received: Array<{ id: string; conf?: string }> = [];
    const onAnswer = (
      id: string,
      _choice: number,
      _op?: string,
      conf?: string,
    ) => {
      received.push({ id, conf });
      if (id === "q1") {
        return Promise.resolve({
          correct: false,
          answer_index: 0,
          explanation: "Stars shine by fusion, not reflection.",
          resolved_topics: 0,
          total_topics: 1,
          retry_queue_count: 1,
          passed: false,
          retry_variant: {
            question_id: "q1-retry",
            topic_id: "top-stars",
            variant_of: "q1",
            is_variant: true,
            prompt: "Which reaction powers a star?",
            choices: ["Fusion", "Combustion"],
          },
        });
      }
      return Promise.resolve({
        correct: true,
        answer_index: 0,
        explanation: "Fusion powers stars.",
        resolved_topics: 1,
        total_topics: 1,
        retry_queue_count: 0,
        passed: true,
      });
    };

    render(
      <LessonTest
        lessonId="l1"
        courseId="c1"
        questions={questions}
        onPass={vi.fn()}
        onAnswer={onAnswer}
      />,
    );

    const sureBtn = screen.getByRole("button", { name: "Sure" });
    fireEvent.click(sureBtn);
    expect(sureBtn).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByLabelText("Reflection"));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));

    expect(await screen.findByText("Surprise")).toBeVisible();
    expect(
      screen.getByText("Stars shine by fusion, not reflection."),
    ).toBeVisible();
    expect(screen.getByRole("status")).toHaveAttribute("data-surprise", "true");

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // Confidence resets to none on retry question; user can tap Guess
    const guessBtn = screen.getByRole("button", { name: "Guess" });
    expect(guessBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(guessBtn);
    fireEvent.click(screen.getByLabelText("Fusion"));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));

    await waitFor(() => expect(received).toHaveLength(2));
    expect(received).toEqual([
      { id: "q1", conf: "sure" },
      { id: "q1-retry", conf: "guess" },
    ]);
  });

  it("hides confidence tap when confidence_tap flag is off", () => {
    setConfidenceTapEnabledForTest(false);
    render(
      <LessonTest
        lessonId="l1"
        courseId="c1"
        questions={questions}
        onPass={vi.fn()}
        onAnswer={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Sure" }),
    ).not.toBeInTheDocument();
  });
});
