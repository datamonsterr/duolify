import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { session } from "../accounts/session";
import { defaultDraft } from "../characters/draft";
import type { LessonCastSnapshot } from "../characters/types";
import { LessonTest } from "./LessonTest";

afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps an optional teach-back draft on failure and can show a self-check summary", async () => {
  const request = vi.spyOn(session, "request");
  const path = "/v1/courses/course/lessons/lesson/teach-back";
  request.mockImplementation(async (endpoint, method) => {
    if (endpoint !== path) return {};
    if (!method) return { turn: 0 };
    const posts = request.mock.calls.filter(
      ([url, verb]) => url === path && verb === "POST",
    );
    if (posts.length === 1) throw new TypeError("Failed to fetch");
    return {
      turn: 3,
      summary: {
        selfCheck: true,
        covered: [],
        missed: [{ text: "Moonrise", slideIndex: 2 }],
      },
    };
  });

  render(
    <LessonTest
      courseId="course"
      lessonId="lesson"
      questions={[]}
      passed
      onPass={vi.fn()}
    />,
  );
  expect(request.mock.calls.some(([url]) => url === path)).toBe(false);
  expect(screen.getByText("Optional, about 1 minute")).toBeVisible();
  const teachBackButton = screen.getByRole("button", { name: "Teach it back" });
  expect(teachBackButton).toHaveAttribute("data-action-level", "secondary");
  expect(
    screen.getByRole("link", { name: /back to your path/i }),
  ).toHaveAttribute("data-action-level", "primary");
  fireEvent.click(teachBackButton);
  const explanation = await screen.findByRole("textbox", {
    name: "Your explanation",
  });
  expect(
    screen.getByText("Explain it like I'm new: what did you learn?"),
  ).toBeVisible();
  expect(document.querySelector(".teach-back-prompt .m-avatar")).not.toBeNull();
  expect(screen.queryByText(/^Tutor:/i)).not.toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: /back to your path/i }),
  ).toBeVisible();
  fireEvent.change(explanation, { target: { value: "  The Moon moves.  " } });
  const send = screen.getByRole("button", { name: "Send explanation" });
  fireEvent.click(send);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not send your explanation.",
  );
  expect(explanation).toHaveValue("  The Moon moves.  ");
  fireEvent.click(send);
  expect(await screen.findByText("Check your explanation")).toBeVisible();
  expect(screen.queryByText("You explained")).not.toBeInTheDocument();
  expect(screen.queryByText("Worth another look")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Moonrise" })).toHaveAttribute(
    "href",
    "/lesson/lesson?slide=2&t=0",
  );
  expect(request).toHaveBeenCalledWith(path, "POST", {
    turn: 0,
    explanation: "The Moon moves.",
  });
});

it("shows You explained, Worth another look, and the pinned cast avatar when provided", async () => {
  const path = "/v1/courses/course/lessons/lesson/teach-back";
  vi.spyOn(session, "request").mockImplementation(async (endpoint, method) => {
    if (endpoint !== path) return {};
    if (!method) return { turn: 0 };
    return {
      turn: 3,
      summary: {
        covered: [{ text: "Earth spins", slideIndex: 0 }],
        missed: [{ text: "Night side", slideIndex: 1 }],
      },
    };
  });
  const doc = defaultDraft("robot");
  const cast: LessonCastSnapshot = {
    cast_source: "custom",
    schema_version: 2,
    rig_version: "v2",
    voice_config_version: "v1",
    speakers: {
      guide: {
        speaker_key: "guide",
        role: "guide",
        character_id: "char-1",
        character_version: 1,
        spec: {
          schema_version: 1,
          rig_version: "original-v1",
          info: { name: doc.info.name, bio: doc.info.bio, backstory: "" },
          personality: {
            traits: [],
            speaking_style: "",
            persona_prompt: "",
          },
          appearance: {
            body_shape: "round",
            palette: { body: "#000", accent: "#fff", outline: "#000" },
            eyes: "round",
            mouth: "smile",
            accessories: [],
          },
          expressions: ["idle"],
          voice_key: "default",
        },
        document: doc,
      },
    },
  };

  render(
    <LessonTest
      courseId="course"
      lessonId="lesson"
      questions={[]}
      passed
      cast={cast}
      onPass={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Teach it back" }));
  const explanation = await screen.findByRole("textbox", {
    name: "Your explanation",
  });
  await vi.waitFor(() =>
    expect(
      document.querySelector(".teach-back-prompt .cv2-preview svg"),
    ).not.toBeNull(),
  );
  expect(document.querySelector(".teach-back-prompt .m-avatar")).toBeNull();
  fireEvent.change(explanation, { target: { value: "Earth turns" } });
  fireEvent.click(screen.getByRole("button", { name: "Send explanation" }));
  expect(await screen.findByText("You explained")).toBeVisible();
  expect(screen.getByText("Worth another look")).toBeVisible();
  expect(screen.queryByText("Covered")).not.toBeInTheDocument();
  expect(screen.queryByText("Missed")).not.toBeInTheDocument();
});

it("places a quiet Need a hint? text-link button under the question stem before choices", () => {
  for (const isVariant of [false, true]) {
    const { unmount } = render(
      <LessonTest
        courseId="course"
        lessonId="lesson"
        questions={[
          {
            question_id: isVariant ? "q1-retry" : "q1",
            topic_id: "t1",
            prompt: "Why does the Sun rise?",
            choices: ["Earth spins", "Sun moves"],
            ...(isVariant ? { is_variant: true, variant_of: "q1" } : {}),
          },
        ]}
        onPass={vi.fn()}
      />,
    );
    const stem = screen.getByRole("heading", {
      name: "Why does the Sun rise?",
    });
    const hint = screen.getByRole("button", { name: "Need a hint?" });
    const firstChoice = screen.getByRole("radio", { name: "Earth spins" });
    const check = screen.getByRole("button", { name: "Check" });

    expect(hint).toHaveClass("tutor-entry-link");
    expect(hint).not.toHaveClass("btn");
    expect(
      screen.queryByRole("button", { name: "Ask the tutor" }),
    ).not.toBeInTheDocument();
    expect(
      stem.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      hint.compareDocumentPosition(firstChoice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      firstChoice.compareDocumentPosition(check) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    unmount();
  }
});
