import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { session } from "../accounts/session";
import {
  setConfidenceTapEnabledForTest,
  setRetentionReviewEnabledForTest,
} from "../../lib/features";
import { ReviewEntry } from "./ReviewEntry";
import { ReviewSession } from "./ReviewSession";

vi.mock("../shell/RouteBoundary", () => ({
  RouteUnavailable: () => <p>unavailable</p>,
}));

afterEach(() => {
  setRetentionReviewEnabledForTest(null);
  setConfidenceTapEnabledForTest(null);
  vi.restoreAllMocks();
});

function withQuery(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

describe("Home ReviewEntry", () => {
  it("renders nothing when due_count is 0", async () => {
    setRetentionReviewEnabledForTest(true);
    vi.spyOn(session, "request").mockResolvedValue({ due_count: 0 });
    const { container } = render(withQuery(<ReviewEntry owner="u1" />));
    await waitFor(() =>
      expect(session.request).toHaveBeenCalledWith("/v1/review/due"),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders Review entry when >=1 topic is due and hides when flag is off", async () => {
    setRetentionReviewEnabledForTest(true);
    vi.spyOn(session, "request").mockResolvedValue({ due_count: 3 });
    render(withQuery(<ReviewEntry owner="u1" />));
    const review = await screen.findByRole("link", { name: "Review" });
    expect(review).toHaveAttribute("href", "/review");
    expect(review).toHaveClass("sec");
    expect(screen.getByText("3 topics due")).toBeVisible();

    setRetentionReviewEnabledForTest(false);
    const { container } = render(withQuery(<ReviewEntry owner="u1" />));
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ReviewSession", () => {
  it("plays mixed-course review questions, highlights Sure miss as Surprise, and completes with streak", async () => {
    setRetentionReviewEnabledForTest(true);
    setConfidenceTapEnabledForTest(true);
    const req = vi.spyOn(session, "request");
    req.mockImplementation(async (path, method, body) => {
      if (path === "/v1/review/sessions" && method === "POST") {
        return {
          session_id: "s1",
          due_count: 2,
          total: 2,
          answered: 0,
          correct: 0,
          completed: false,
          questions: [
            {
              question_id: "q1",
              course_id: "c1",
              course_title: "Astronomy",
              lesson_id: "l1",
              lesson_title: "Moon",
              topic_id: "phases",
              prompt: "Why does the Moon have phases?",
              choices: ["Sun angle", "Earth shadow"],
            },
            {
              question_id: "q2",
              course_id: "c2",
              course_title: "Botany",
              lesson_id: "l2",
              lesson_title: "Roots",
              topic_id: "osmosis",
              prompt: "How do roots take in water?",
              choices: ["Osmosis", "Evaporation"],
            },
          ],
        };
      }
      if (path === "/v1/review/sessions/s1/answer" && method === "POST") {
        const b = body as { question_id: string; confidence?: string };
        if (b.question_id === "q1") {
          return {
            correct: false,
            answer_index: 0,
            explanation: "Sun-Moon angle determines the lit crescent.",
            answered: 1,
            correct_count: 0,
            total: 2,
            completed: false,
            streak_counted: false,
          };
        }
        return {
          correct: true,
          answer_index: 0,
          explanation: "Osmosis moves water across root membranes.",
          answered: 2,
          correct_count: 1,
          total: 2,
          completed: true,
          streak_counted: true,
        };
      }
      return {};
    });

    render(withQuery(<ReviewSession />));

    expect(await screen.findByText("Astronomy · Moon")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Sure" }));
    fireEvent.click(screen.getByLabelText("Earth shadow"));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));

    expect(await screen.findByText("Surprise")).toBeVisible();
    expect(
      screen.getByText("Sun-Moon angle determines the lit crescent."),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Botany · Roots")).toBeVisible();
    fireEvent.click(screen.getByLabelText("Osmosis"));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("Correct!");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Review complete!")).toBeVisible();
    expect(screen.getByText("Streak updated for today")).toBeVisible();
  });
});

describe("ReviewSession landmarks", () => {
  it("renders no main landmark of its own (the app shell owns it)", async () => {
    setRetentionReviewEnabledForTest(true);
    vi.spyOn(session, "request").mockResolvedValue({
      session_id: "s1",
      due_count: 1,
      total: 1,
      answered: 0,
      correct: 0,
      completed: false,
      questions: [
        {
          question_id: "q1",
          course_id: "c1",
          course_title: "Astronomy",
          lesson_id: "l1",
          lesson_title: "Moon",
          topic_id: "phases",
          prompt: "Why does the Moon have phases?",
          choices: ["Sun angle", "Earth shadow"],
        },
      ],
    });
    const { container } = render(
      withQuery(
        <main>
          <ReviewSession />
        </main>,
      ),
    );
    expect(await screen.findByText("Astronomy · Moon")).toBeVisible();
    expect(screen.getAllByRole("main")).toHaveLength(1);
    const legend = container.querySelector("legend") as HTMLElement;
    expect(legend.style.left).toBe("");
  });
});

describe("ReviewSession semantics", () => {
  it("uses h1 for the empty state and marks loading as busy", async () => {
    setRetentionReviewEnabledForTest(true);
    vi.spyOn(session, "request").mockResolvedValue({
      session_id: null,
      due_count: 0,
      total: 0,
      answered: 0,
      correct: 0,
      completed: false,
      questions: [],
    });
    render(withQuery(<ReviewSession />));
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(await screen.findByRole("heading", { level: 1 })).toBeVisible();
  });

  it("styles the load error alert", async () => {
    setRetentionReviewEnabledForTest(true);
    vi.spyOn(session, "request").mockRejectedValue(new Error("boom"));
    render(withQuery(<ReviewSession />));
    expect(await screen.findByRole("alert")).toHaveClass("review-error");
  });
});

describe("ReviewSession safety", () => {
  it("does not start a session while the flag is off", async () => {
    setRetentionReviewEnabledForTest(false);
    const req = vi.spyOn(session, "request").mockResolvedValue({});
    render(withQuery(<ReviewSession />));
    await new Promise((r) => setTimeout(r, 20));
    expect(req).not.toHaveBeenCalledWith("/v1/review/sessions", "POST");
  });

  it("shows a retryable error when submitting an answer fails", async () => {
    setRetentionReviewEnabledForTest(true);
    setConfidenceTapEnabledForTest(false);
    let answerCalls = 0;
    vi.spyOn(session, "request").mockImplementation(async (path) => {
      if (path === "/v1/review/sessions") {
        return {
          session_id: "s1",
          due_count: 1,
          total: 1,
          answered: 0,
          correct: 0,
          completed: false,
          questions: [
            {
              question_id: "q1",
              course_id: "c1",
              course_title: "Astronomy",
              lesson_id: "l1",
              lesson_title: "Moon",
              topic_id: "phases",
              prompt: "Why crescent?",
              choices: ["Sun angle", "Earth shadow"],
            },
          ],
        };
      }
      answerCalls++;
      if (answerCalls === 1) throw new Error("network");
      return {
        correct: true,
        answer_index: 0,
        answered: 1,
        correct_count: 1,
        total: 1,
        completed: true,
        streak_counted: false,
      };
    });
    render(withQuery(<ReviewSession />));
    fireEvent.click(await screen.findByLabelText("Sun angle"));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(
      await screen.findByText("Could not submit your answer."),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(answerCalls).toBe(2));
    expect(screen.queryByText("Could not submit your answer.")).toBeNull();
  });
});
