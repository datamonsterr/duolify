import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BuilderSession } from "./api";
import { outline, plannedSession } from "./plan_card_fixtures";

const server = vi.hoisted(() => ({
  head: null as BuilderSession | null,
  calls: [] as { path: string; method: string; body: unknown }[],
}));
vi.mock("../../accounts/session", () => ({
  session: {
    current: () => ({ id: "owner" }),
    request: async (path: string, method: string, body?: unknown) => {
      server.calls.push({ path, method, body });
      if (path.endsWith("/plan") && method === "GET")
        return structuredClone(outline);
      if (path.includes("/previews/"))
        return {
          version_id: "v-1",
          version_number: 1,
          course_id: "course-1",
          plan_revision: 1,
          slide_count: 2,
          duration_ms: 6000,
          manifest_ref: "previews/v-1",
          slides: [
            {
              slide_id: "a",
              html: "<div id=root>A</div>",
              duration_ms: 3000,
              narration: "First narration",
            },
            {
              slide_id: "b",
              html: "<div id=root>B</div>",
              duration_ms: 3000,
              narration: "Second narration",
            },
          ],
        };
      return structuredClone(server.head);
    },
  },
}));

import { CourseBuilder } from "./CourseBuilder";

const turn = (id: string, block: unknown) => ({
  schema_version: 1,
  session_id: "s1",
  session_revision: 8,
  turn_id: id,
  blocks: [block],
});
const action = (id: string, kind: string, target: string) => ({
  action_id: id,
  kind,
  expected_session_revision: 8,
  target_ids: [target],
});
function at(state: string, last: unknown, extra: Partial<BuilderSession> = {}) {
  const head = plannedSession();
  head.state = state;
  head.stage = 4;
  head.revision = 8;
  head.job_id = "job-1";
  head.turns = [...head.turns, last as never];
  return Object.assign(head, extra);
}
const progress = {
  block_id: "block-progress",
  type: "progress.live",
  payload_version: 1,
  payload: {
    job_id: "job-1",
    sequence: 8,
    step_id: "write_preview",
    completed_count: 1,
    total_count: 3,
    checkpoint_ids: ["course_saved"],
    can_stop: true,
  },
  actions: [action("action-stop-1", "stop_job", "job-1")],
};
const failed = {
  block_id: "block-failed",
  type: "status.error",
  payload_version: 1,
  payload: {
    job_id: "job-1",
    reason_code: "unavailable",
    safe_checkpoint_ids: ["course_saved"],
    retry_action_id: "action-retry-1",
    retry_after_seconds: null,
  },
  actions: [action("action-retry-1", "retry_job", "job-1")],
};
const ready = {
  block_id: "block-preview",
  type: "preview.lesson",
  payload_version: 1,
  payload: {
    course_id: "course-1",
    plan_revision: 1,
    version_id: "v-1",
    version_number: 1,
    manifest_ref: "previews/v-1",
    slide_count: 2,
    duration_ms: 6000,
    stale: false,
  },
  actions: [action("action-open-v1", "open_preview", "v-1")],
};

beforeEach(() => {
  localStorage.clear();
  server.calls = [];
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
const mount = () =>
  render(<CourseBuilder owner="owner" sessionId="s1" onClose={() => {}} />);

it("shows measured progress with Stop, and the plan card no longer offers Create", async () => {
  server.head = at("preview_generating", turn("t-progress", progress), {
    course_id: "course-1",
  });
  mount();
  expect(await screen.findByText(/1 \/ 3 completed/)).toBeInTheDocument();
  expect(
    document
      .querySelector('[role="progressbar"]')
      ?.getAttribute("aria-valuenow"),
  ).toBe("1");
  expect(screen.getByText(/course saved/i)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create course" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(server.calls.find((c) => c.path.endsWith("/stop"))).toBeTruthy(),
  );
  expect(server.calls.find((c) => c.path.endsWith("/stop"))).toMatchObject({
    method: "POST",
    body: { action_id: "action-stop-1", job_id: "job-1" },
  });
});

it("a failed preview offers a free retry that targets the same job", async () => {
  server.head = at("preview_failed", turn("t-failed", failed), {
    course_id: "course-1",
  });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(server.calls.find((c) => c.path.endsWith("/retry"))).toBeTruthy(),
  );
  expect(server.calls.find((c) => c.path.endsWith("/retry"))?.body).toEqual({
    action_id: "action-retry-1",
    job_id: "job-1",
  });
});

it("a ready preview plays lesson 1 in the sandboxed Preview panel", async () => {
  server.head = at("preview_ready", turn("t-ready", ready), {
    course_id: "course-1",
    selected_preview_version_id: "v-1",
  });
  mount();
  const deck = await screen.findByRole("region", { name: "Lesson 1 preview" });
  await waitFor(() => expect(deck).toHaveTextContent("Lesson 1 · Stars"));
  expect(deck).toHaveTextContent("Slide 1 of 2");
  const frame = deck.querySelector("iframe");
  expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame?.hasAttribute("allow-same-origin")).toBe(false);
  expect(screen.getByText("First narration")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  expect(screen.getByText("Slide 2 of 2")).toBeInTheDocument();
  expect(server.calls.some((c) => c.path.includes("/previews/v-1"))).toBe(true);
});
