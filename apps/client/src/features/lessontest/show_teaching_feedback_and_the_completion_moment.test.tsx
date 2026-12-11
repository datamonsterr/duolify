import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { credentialStore } from "../accounts/session";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { server } from "../../test/setup";
import {
  LessonTest,
  type AnswerResult,
  type LessonTestProps,
} from "./LessonTest";

const questions = [
  {
    question_id: "q1",
    topic_id: "t1",
    prompt: "What is altitude measured from?",
    choices: ["The horizon", "The zenith", "The pole"],
  },
  {
    question_id: "q2",
    topic_id: "t2",
    prompt: "Which way does Earth turn?",
    choices: ["West to east", "East to west"],
  },
];

function mount(onAnswer: LessonTestProps["onAnswer"], passed = false) {
  return render(
    <LessonTest
      lessonId="l1"
      courseId="c1"
      title="Night sky"
      questions={questions}
      passed={passed}
      onPass={vi.fn()}
      onExit={vi.fn()}
      onAnswer={onAnswer}
    />,
  );
}

async function answer(label: string) {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole("button", { name: /^Check$/ }));
}

const pass = (extra: Partial<AnswerResult> = {}): AnswerResult => ({
  correct: true,
  explanation: "Correct! Measured from the horizon.",
  resolved_topics: 2,
  total_topics: 2,
  retry_queue_count: 0,
  passed: true,
  ...extra,
});

async function finish(extra: Partial<AnswerResult> = {}) {
  mount(vi.fn().mockResolvedValue(pass(extra)));
  await answer("The horizon");
  fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
}

describe("lesson test teaching feedback (UI-7)", () => {
  afterEach(() => credentialStore.write(null));
  beforeEach(async () => {
    await credentialStore.write({
      access_token: "ui7-access",
      refresh_token: "ui7-refresh",
      expires_in: 900,
    });
    server.use(
      http.get("*/v1/gamification/lessons/l1", () =>
        HttpResponse.json({ xp: 15, perfect: false }),
      ),
      http.get("*/v1/gamification/streak", () =>
        HttpResponse.json({ current_days: 8, today_done: true }),
      ),
      http.get("*/v1/gamification", () =>
        HttpResponse.json({
          total_xp: 15,
          daily_xp: 25,
          daily_goal: 20,
          goal_options: [10, 20],
          goal_met: true,
          local_date: "2026-12-01",
          time_zone: "UTC",
        }),
      ),
    );
  });

  it("shows plain 'Question n of m' instead of the resolved and retry pills", () => {
    mount(vi.fn());
    expect(screen.getByText("Question 1 of 2")).toBeInTheDocument();
    expect(screen.queryByText(/Resolved \d+ of/)).toBeNull();
    expect(screen.queryByText(/Retry queue/)).toBeNull();
    const bar = screen.getByRole("progressbar", { name: "Test progress" });
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "2");
  });

  it("wrong answer: a danger banner with icon and title, a plain retry line and a normal Continue", async () => {
    mount(
      vi.fn().mockResolvedValue({
        correct: false,
        explanation: "Altitude starts at the horizon.",
        resolved_topics: 0,
        total_topics: 2,
        retry_queue_count: 1,
        passed: false,
        retry_variant: {
          question_id: "q1b",
          topic_id: "t1",
          is_variant: true,
          variant_of: "q1",
          prompt: "Fresh wording",
          choices: ["A", "B"],
        },
      }),
    );
    await answer("The zenith");
    await screen.findByText("Not quite — here's why");
    const notice = screen
      .getByText("Not quite — here's why")
      .closest("[data-feedback]") as HTMLElement;
    expect(notice).toHaveAttribute("data-feedback", "danger");
    expect(notice.querySelector('[data-icon="warning"]')).not.toBeNull();
    expect(screen.getByText("You'll see this idea again")).toBeInTheDocument();
    // Progress counts questions in the queue, which now includes the variant.
    expect(screen.getByText("Question 1 of 3")).toBeInTheDocument();
    const cont = screen.getByRole("button", { name: "Continue" });
    expect(cont.getAttribute("style") ?? "").not.toMatch(/background/);
    expect(cont).toHaveClass("btn");
    expect(cont).not.toHaveClass("bad");
  });

  it("correct answer: a success banner with a check icon and title", async () => {
    mount(
      vi.fn().mockResolvedValue({
        correct: true,
        explanation: "Correct! Right.",
        resolved_topics: 1,
        total_topics: 2,
        passed: false,
      }),
    );
    await answer("The horizon");
    const title = await screen.findByText("Correct!");
    const notice = title.closest("[data-feedback]") as HTMLElement;
    expect(notice).toHaveAttribute("data-feedback", "success");
    expect(notice.querySelector('[data-icon="check"]')).not.toBeNull();
  });

  it("finish: localized completion title, N3 tiles from existing API data, daily goal and one primary Continue", async () => {
    await finish({ next_lesson_id: "l2", next_lesson_status: "current" });
    expect(
      await screen.findByRole("heading", { name: "Lesson complete!" }),
    ).toBeInTheDocument();
    const tiles = [...document.querySelectorAll("[data-stat-tile]")];
    expect(tiles.map((t) => t.getAttribute("data-stat-tile"))).toEqual([
      "xp",
      "streak",
      "info",
    ]);
    expect(await screen.findByText("+15 XP")).toBeInTheDocument();
    expect(await screen.findByText("8 days")).toBeInTheDocument();
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(await screen.findByText("25 / 20 XP today")).toBeInTheDocument();
    const primary = document.querySelectorAll('[data-action-level="primary"]');
    expect(primary).toHaveLength(1);
    expect(primary[0]).toHaveTextContent("Continue");
    expect(primary[0]).toHaveAttribute("href", "/lesson/l2");
    expect(
      screen.getByRole("link", { name: "Back to learn path" }),
    ).toHaveAttribute("href", "/course/c1");
  });

  it("finish: the streak tile is left out, not invented, when the streak cannot be read", async () => {
    server.use(
      http.get("*/v1/gamification/streak", () =>
        HttpResponse.json({ error: "down" }, { status: 503 }),
      ),
    );
    await finish();
    await screen.findByText("+15 XP");
    expect(document.querySelector('[data-stat-tile="streak"]')).toBeNull();
    expect(document.querySelector('[data-stat-tile="xp"]')).not.toBeNull();
  });

  describe("next-lesson card", () => {
    it("preparing", async () => {
      await finish({
        next_lesson_id: "l2",
        next_lesson_status: "ready_to_generate",
      });
      const card = (await screen.findByText("Next lesson: preparing")).closest(
        "[data-next-lesson]",
      );
      expect(card).toHaveAttribute("data-next-lesson", "preparing");
      expect(card).toHaveAttribute("role", "status");
      expect(card?.querySelector('[data-icon="hourglass"]')).not.toBeNull();
    });

    it("needs credits, with the figures only when the API sent them", async () => {
      await finish({
        next_lesson_id: "l2",
        next_lesson_status: "insufficient_credits",
        required_credits: 190,
        available_credits: 12,
      });
      expect(
        await screen.findByText("Next lesson needs 190 credits"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "Purchased balance: 12. Your progress is saved; prepare it whenever you're ready.",
        ),
      ).toBeInTheDocument();
      const link = screen.getByRole("link", { name: "See credit options" });
      expect(link).toHaveAttribute("href", "/credits");
      expect(link).toHaveClass("sec");
    });

    it("needs credits without figures does not invent any", async () => {
      await finish({
        next_lesson_id: "l2",
        next_lesson_status: "insufficient_credits",
      });
      expect(
        await screen.findByText("Next lesson needs credits"),
      ).toBeInTheDocument();
      expect(screen.queryByText(/190|Purchased balance/)).toBeNull();
    });

    it("failed: a danger banner, a secondary retry and completion standing", async () => {
      await finish({ next_lesson_id: "l2", next_lesson_status: "failed" });
      const banner = (
        await screen.findByText("Next lesson couldn't be prepared")
      ).closest("[data-next-lesson]") as HTMLElement;
      expect(banner).toHaveAttribute("data-next-lesson", "failed");
      expect(banner).toHaveAttribute("role", "alert");
      expect(banner.querySelector('[data-icon="error"]')).not.toBeNull();
      const retry = screen.getByRole("button", { name: /Try again/ });
      expect(retry).toHaveClass("sec");
      expect(
        screen.getByRole("heading", { name: "Lesson complete!" }),
      ).toBeInTheDocument();
    });

    it("no next lesson: no card", async () => {
      await finish();
      await screen.findByText("+15 XP");
      expect(document.querySelector("[data-next-lesson]")).toBeNull();
    });
  });

  it("review replay: no XP tile, an info note that XP was already earned", async () => {
    mount(vi.fn(), true);
    expect(await screen.findByText("Review complete")).toBeInTheDocument();
    expect(
      screen.getByText("XP was already earned for this lesson."),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-stat-tile="xp"]')).toBeNull();
  });

  it("reduced motion shows a static check; otherwise the one short accent plays", async () => {
    for (const reduced of [true, false]) {
      const { unmount } = render(
        <UiPreferencesProvider initialPreferences={{ reduceMotion: reduced }}>
          <LessonTest
            lessonId="l1"
            courseId="c1"
            questions={questions}
            passed
            onPass={vi.fn()}
            onExit={vi.fn()}
          />
        </UiPreferencesProvider>,
      );
      const medallion = document.querySelector("[data-medallion]");
      expect(medallion).toHaveAttribute(
        "data-motion",
        reduced ? "static" : "play",
      );
      expect(medallion?.querySelector('[data-icon="check"]')).not.toBeNull();
      unmount();
    }
  });

  it("uses mode tokens only: no color, size or inline style literals left in LessonTest.tsx (B2)", () => {
    const source = readFileSync(
      resolve("src/features/lessontest/LessonTest.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(source).not.toMatch(/\bfontSize:\s*["'\d]/);
    expect(source).not.toMatch(/\b(?:backgroundColor|borderColor):/);
    const css = readFileSync(
      resolve("src/features/lessontest/lessontest.css"),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toMatch(/\.lt-finish-title\s*\{[^}]*color:\s*var\(--text\)/);
  });
});
