import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { credentialStore } from "../accounts/session";
import { server } from "../../test/setup";
import { track } from "../../lib/analytics";
import {
  LessonTest,
  type AnswerResult,
  type LessonTestProps,
} from "./LessonTest";

vi.mock("../../lib/analytics", async (original) => ({
  ...(await original<typeof import("../../lib/analytics")>()),
  track: vi.fn(),
}));

const questions = [
  {
    question_id: "q1",
    topic_id: "t1",
    prompt: "What is altitude measured from?",
    choices: ["The horizon", "The zenith"],
  },
  {
    question_id: "q2",
    topic_id: "t2",
    prompt: "Which way does Earth turn?",
    choices: ["West to east", "East to west"],
  },
];
const wrong: AnswerResult = {
  correct: false,
  explanation: "Altitude starts at the horizon.",
  resolved_topics: 0,
  total_topics: 2,
  retry_queue_count: 1,
  passed: false,
};
const right: AnswerResult = {
  correct: true,
  explanation: "Correct! Yes.",
  resolved_topics: 1,
  total_topics: 2,
  passed: false,
};

function mount(
  onAnswer: LessonTestProps["onAnswer"],
  extra: Partial<LessonTestProps> = {},
) {
  return render(
    <LessonTest
      lessonId="l1"
      courseId="c1"
      questions={questions}
      onPass={vi.fn()}
      onExit={vi.fn()}
      onAnswer={onAnswer}
      {...extra}
    />,
  );
}
const check = (label: string) => {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole("button", { name: /^Check$/ }));
};

beforeEach(async () => {
  localStorage.clear();
  await credentialStore.write({
    access_token: "a",
    refresh_token: "r",
    expires_in: 900,
  });
  server.use(
    http.get("*/v1/gamification/lessons/l1", () =>
      HttpResponse.json({ xp: 15, perfect: false }),
    ),
    http.get("*/v1/gamification/streak", () =>
      HttpResponse.json({ current_days: 2, today_done: true }),
    ),
    http.get("*/v1/gamification", () =>
      HttpResponse.json({
        total_xp: 15,
        daily_xp: 15,
        daily_goal: 20,
        goal_options: [10, 20],
        goal_met: false,
        local_date: "2026-12-01",
        time_zone: "UTC",
      }),
    ),
  );
});
afterEach(() => {
  credentialStore.write(null);
  vi.mocked(track).mockClear();
});

describe("focus management", () => {
  it("moves focus to Continue on submit and to the next question heading on Continue", async () => {
    mount(vi.fn().mockResolvedValue(right));
    check("The horizon");
    const cont = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(document.activeElement).toBe(cont));
    fireEvent.click(cont);
    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "Which way does Earth turn?",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading).toHaveAttribute("tabindex", "-1");
  });

  it("focuses the finish heading, an h1 with tabindex -1, on completion", async () => {
    mount(
      vi.fn().mockResolvedValue({ ...right, passed: true, resolved_topics: 2 }),
    );
    check("The horizon");
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    const heading = await screen.findByRole("heading", {
      level: 1,
      name: "One idea clearer.",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading).toHaveAttribute("tabindex", "-1");
  });

  it("the waiting-to-sync title is an h1", () => {
    localStorage.setItem(
      "lessontest:sync-queue:l1",
      JSON.stringify([
        { operation_key: "k", question_id: "q1", choice_index: 0 },
      ]),
    );
    mount(vi.fn());
    expect(
      screen.getByRole("heading", { level: 1, name: "Waiting to sync" }),
    ).toBeInTheDocument();
  });
});

describe("live region", () => {
  it("keeps one polite node mounted from the start; it holds the verdict text only, never buttons", async () => {
    mount(
      vi.fn().mockResolvedValue({
        ...wrong,
        offer_recap: true,
        offer_leave_resume: true,
        recap_slides: [
          {
            slide_id: "s",
            html: "<p>x</p>",
            duration_ms: 1,
            topic_ids: ["t1"],
          },
        ],
      }),
    );
    const live = document.querySelector('[aria-live="polite"]') as HTMLElement;
    expect(live).not.toBeNull();
    expect(live).toHaveTextContent("");
    check("The zenith");
    await screen.findByText("Not quite — here's why");
    expect(document.querySelector('[aria-live="polite"]')).toBe(live);
    expect(live).toHaveTextContent("Not quite — here's why");
    expect(live).toHaveTextContent("Altitude starts at the horizon.");
    expect(live.querySelector("button, a")).toBeNull();
    const recap = screen.getByRole("button", { name: "Review topic recap" });
    const leave = screen.getByRole("button", {
      name: "Leave and resume later",
    });
    expect(live.contains(recap)).toBe(false);
    expect(live.contains(leave)).toBe(false);
    expect(document.querySelectorAll('[role="status"] button')).toHaveLength(0);
  });
});

describe("hotkeys", () => {
  it("ignores Enter and number keys while waiting to sync and clears the stale selection", async () => {
    const onAnswer = vi.fn().mockRejectedValue(new Error("Failed to fetch"));
    mount(onAnswer, { questions: [questions[0]] });
    check("The horizon");
    await screen.findByRole("heading", { name: "Waiting to sync" });
    expect(onAnswer).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.keyDown(window, { key: "Enter" });
    await act(async () => {});
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it("leaves Enter alone on links and non-submit buttons", async () => {
    const onAnswer = vi.fn().mockResolvedValue({
      ...wrong,
      offer_recap: true,
      recap_slides: [
        { slide_id: "s", html: "<p>x</p>", duration_ms: 1, topic_ids: ["t1"] },
      ],
    });
    mount(onAnswer);
    fireEvent.click(screen.getByLabelText("The horizon"));
    fireEvent.keyDown(screen.getByRole("link", { name: "Exit test" }), {
      key: "Enter",
    });
    await act(async () => {});
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Check$/ }));
    const recap = await screen.findByRole("button", {
      name: "Review topic recap",
    });
    fireEvent.keyDown(recap, { key: "Enter" });
    await act(async () => {});
    // Still on the feedback for question 1: Enter did not Continue past it.
    expect(
      screen.getByText("What is altitude measured from?"),
    ).toBeInTheDocument();
    expect(screen.getByText("Question 1 of 2")).toBeInTheDocument();
  });

  it("still checks and continues with Enter from the page", async () => {
    const onAnswer = vi.fn().mockResolvedValue(right);
    mount(onAnswer);
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.keyDown(window, { key: "Enter" });
    await screen.findByText("Correct!");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(await screen.findByText("Question 2 of 2")).toBeInTheDocument();
  });
});

describe("small fixes", () => {
  it("hides the neutral Buo wrapper from assistive tech", async () => {
    mount(vi.fn().mockResolvedValue(right));
    check("The horizon");
    const reaction = await screen.findByTestId("character-reaction");
    expect(reaction.firstElementChild).toHaveAttribute("aria-hidden", "true");
  });

  it("marks the tiles busy until the streak has loaded too", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get("*/v1/gamification/streak", async () => {
        await gate;
        return HttpResponse.json({ current_days: 2, today_done: true });
      }),
    );
    mount(
      vi.fn().mockResolvedValue({ ...right, passed: true, resolved_topics: 2 }),
    );
    check("The horizon");
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await screen.findByText("+15 XP");
    const tiles = document.querySelector(".lt-tiles") as HTMLElement;
    expect(tiles).toHaveAttribute("aria-busy", "true");
    release();
    await screen.findByText("2 days");
    expect(tiles).toHaveAttribute("aria-busy", "false");
  });

  it("pluralises the credits figure", async () => {
    mount(
      vi.fn().mockResolvedValue({
        ...right,
        passed: true,
        next_lesson_id: "l2",
        next_lesson_status: "insufficient_credits",
        required_credits: 1,
      }),
    );
    check("The horizon");
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText("Next lesson needs 1 credit"),
    ).toBeInTheDocument();
  });

  it("labels the XP tile with the board copy", async () => {
    mount(
      vi.fn().mockResolvedValue({ ...right, passed: true, resolved_topics: 2 }),
    );
    check("The horizon");
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Total XP")).toBeInTheDocument();
  });
});

describe("lesson_test analytics are unchanged", () => {
  it("fires ui_test_retry_presented for a variant and lesson_test_recap_shown from the recap button", async () => {
    const variant = {
      question_id: "q1b",
      topic_id: "t1",
      is_variant: true,
      variant_of: "q1",
      prompt: "Fresh wording",
      choices: ["A", "B"],
    };
    mount(
      vi.fn().mockResolvedValue({
        ...wrong,
        retry_variant: variant,
        offer_recap: true,
        recap_slides: [
          {
            slide_id: "s",
            html: "<p>x</p>",
            duration_ms: 1,
            topic_ids: ["t1"],
          },
        ],
      }),
      { minGap: 0 },
    );
    check("The zenith");
    fireEvent.click(
      await screen.findByRole("button", { name: "Review topic recap" }),
    );
    expect(track).toHaveBeenCalledWith("lesson_test_recap_shown", {
      lesson_id: "l1",
      topic_id: "t1",
    });
    fireEvent.click(screen.getByRole("button", { name: /Return to test/i }));
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("ui_test_retry_presented", {
        lesson_id: "l1",
        topic_id: "t1",
      }),
    );
  });
});
