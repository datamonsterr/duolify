import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BuilderSession } from "./api";
import { outline } from "./plan_card_fixtures";

const server = vi.hoisted(() => ({ head: null as BuilderSession | null }));
vi.mock("../../accounts/session", () => ({
  session: {
    current: () => ({ id: "owner" }),
    request: async (
      path: string,
      method: string,
      body?: { answers: Record<string, unknown> },
    ) => {
      const head = server.head!;
      if (path.endsWith("/plan") && method === "GET") return outline;
      if (method === "PUT") {
        for (const [k, v] of Object.entries(body!.answers)) {
          if (JSON.stringify(head.answers[k]) !== JSON.stringify(v)) {
            head.answers[k] = v;
            head.checkpoint_revisions[k] =
              (head.checkpoint_revisions[k] ?? 0) + 1;
          }
        }
        head.revision += 1;
      }
      if (path.endsWith("/plan") && method === "POST") {
        // The server saved its status.error turn, then the response itself failed.
        head.state = "plan_failed";
        head.revision += 1;
        head.turns = [
          {
            schema_version: 1,
            session_id: "s1",
            session_revision: head.revision,
            turn_id: "t-failed",
            blocks: [
              {
                block_id: "b-failed",
                type: "status.error",
                payload_version: 1,
                payload: {
                  job_id: null,
                  reason_code: "unavailable",
                  safe_checkpoint_ids: [],
                  retry_action_id: "a-retry",
                  retry_after_seconds: null,
                },
                actions: [
                  {
                    action_id: "a-retry",
                    kind: "retry_plan",
                    expected_session_revision: head.revision,
                    target_ids: [],
                  },
                ],
              },
            ],
          },
        ] as never;
        throw Object.assign(new Error("boom"), { status: 500 });
      }
      return structuredClone(head);
    },
  },
}));

import { CourseBuilder } from "./CourseBuilder";

const names = [
  "details_confirmation",
  "duration",
  "days_per_week",
  "lesson_length",
  "lesson_styles",
  "focus_topics",
  "purpose",
  "topic",
];

beforeEach(() => {
  localStorage.clear();
  server.head = {
    schema_version: 1,
    session_id: "s1",
    revision: 3,
    state: "details",
    stage: 2,
    answers: {
      topic: "Astronomy",
      purpose: "kids",
      focus_topics: ["basics"],
      duration: "3m",
      days_per_week: 5,
      lesson_length: "10",
      lesson_styles: ["quiz"],
      details_confirmation: names.map((n) => `${n}:1`),
    },
    checkpoint_revisions: Object.fromEntries(names.map((n) => [n, 1])),
    turns: [],
    plan_revision: 0,
    plan_id: null,
    job_id: null,
    course_id: null,
    selected_preview_version_id: null,
    expires_at: "2099-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  } as unknown as BuilderSession;
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("a plan request that fails with 5xx shows the saved status.error turn at once", async () => {
  render(<CourseBuilder owner="owner" sessionId="s1" onClose={() => {}} />);
  const receipt = (await screen.findAllByText(/3 months · 5 days/))
    .map((node) => node.closest<HTMLElement>(".bb-receipt"))
    .find(Boolean)!;
  fireEvent.click(within(receipt).getByRole("button", { name: "Edit" }));
  fireEvent.click(await screen.findByRole("button", { name: "Make a plan" }));
  expect(
    await screen.findByRole("button", { name: "Try again" }),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByText(/Your answer was not saved/)).toBeNull(),
  );
});
