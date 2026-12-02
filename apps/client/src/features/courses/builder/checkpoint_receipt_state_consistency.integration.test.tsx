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

const server = vi.hoisted(() => ({ head: null as BuilderSession | null }));
vi.mock("../../accounts/session", () => ({
  session: {
    current: () => ({ id: "owner" }),
    request: async (
      _path: string,
      method: string,
      body?: { answers: Record<string, unknown> },
    ) => {
      const head = server.head!;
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
      return structuredClone(head);
    },
  },
}));

import { CourseBuilder } from "./CourseBuilder";

const stamp = [
  "days_per_week:1",
  "duration:1",
  "focus_topics:1",
  "lesson_length:1",
  "lesson_styles:1",
  "purpose:1",
];
function seed(answers: Record<string, unknown>): BuilderSession {
  return {
    schema_version: 1,
    session_id: "s1",
    revision: 3,
    state: "details",
    stage: 2,
    answers: { topic: "Astronomy", ...answers },
    checkpoint_revisions: Object.fromEntries(
      [
        "topic",
        "purpose",
        "focus_topics",
        "duration",
        "days_per_week",
        "lesson_length",
        "lesson_styles",
      ].map((k) => [k, 1]),
    ),
    turns: [],
    plan_revision: 0,
    plan_id: null,
    job_id: null,
    course_id: null,
    selected_preview_version_id: null,
    expires_at: "2099-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}
const full = {
  purpose: "kids",
  focus_topics: ["basics", "history"],
  duration: "3m",
  days_per_week: 5,
  lesson_length: "10",
  lesson_styles: ["quiz"],
  details_confirmation: stamp,
};

function setMobile(matches: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}
beforeEach(() => {
  localStorage.clear();
  setMobile(false);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const mount = () =>
  render(<CourseBuilder owner="owner" sessionId="s1" onClose={() => {}} />);

it("sidebar, rail count and receipts agree with session state", async () => {
  server.head = seed(full);
  mount();
  const bar = await screen.findByRole("progressbar", {
    name: "Builder progress",
  });
  expect(bar).toHaveAttribute("aria-valuenow", "60");
  expect(screen.getAllByText("6/10").length).toBeGreaterThan(0);
  const group = screen.getByRole("group", { name: /2 · Details/ });
  expect(within(group).getByText("3 months · 5 days/week")).toBeInTheDocument();
  expect(screen.queryByText("Re-check plan")).toBeNull();
  expect(screen.queryByText("Re-check")).toBeNull();

  // Upstream edit: receipt and panel both flag it; count drops.
  server.head!.answers.purpose = "fun";
  server.head!.checkpoint_revisions.purpose = 2;
  cleanup();
  mount();
  await waitFor(() =>
    expect(screen.getAllByText("Re-check plan").length).toBeGreaterThan(0),
  );
  expect(screen.getByText("Re-check")).toBeInTheDocument(); // receipt chip
  expect(screen.getAllByText("3/10").length).toBeGreaterThan(0);
  expect(
    screen.getByRole("progressbar", { name: "Builder progress" }),
  ).toHaveAttribute("aria-valuenow", "30");
});

it("revisit and row click reopen the step", async () => {
  server.head = seed(full);
  mount();
  const group = await screen.findByRole("group", { name: /1 · Guided/ });
  fireEvent.click(within(group).getByRole("button", { name: "Revisit" }));
  expect(
    await screen.findByRole("button", { name: "Just for fun" }),
  ).toBeInTheDocument();
  cleanup();
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "Reopen Duration & pace" }),
  );
  expect(
    await screen.findByRole("button", { name: "Make a plan" }),
  ).toBeInTheDocument();
});

it("partial session shows Not yet and the same count on the mobile sheet tab", async () => {
  setMobile(true);
  server.head = seed({ purpose: "kids" });
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "Open checkpoints and preview" }),
  );
  expect(
    await screen.findByRole("tab", { name: "Checkpoints 2/10" }),
  ).toBeInTheDocument();
  const group = screen.getByRole("group", { name: /1 · Guided/ });
  expect(within(group).getAllByText("Not yet")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Revisit" })).toBeNull();
});
