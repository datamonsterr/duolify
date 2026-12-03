import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BuilderSession } from "./api";

const server = vi.hoisted(() => ({
  head: null as BuilderSession | null,
  beforeSave: vi.fn<(answers: Record<string, unknown>) => Promise<void>>(),
}));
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
        await server.beforeSave(body!.answers);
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

function seed(): BuilderSession {
  return {
    schema_version: 1,
    session_id: "s1",
    revision: 3,
    state: "details",
    stage: 2,
    answers: {
      topic: "Astronomy",
      purpose: "kids",
      focus_topics: ["basics", "history"],
      duration: "3m",
      days_per_week: 5,
      lesson_length: "10",
      lesson_styles: ["quiz"],
      details_confirmation: [
        "days_per_week:1",
        "duration:1",
        "focus_topics:1",
        "lesson_length:1",
        "lesson_styles:1",
        "purpose:1",
      ],
    },
    checkpoint_revisions: {
      topic: 1,
      purpose: 1,
      focus_topics: 1,
      duration: 1,
      days_per_week: 1,
      lesson_length: 1,
      lesson_styles: 1,
      details_confirmation: 1,
    },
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

beforeEach(() => {
  localStorage.clear();
  server.head = seed();
  server.beforeSave.mockReset();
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

function holdResponse() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

it("keeps the latest pace visible and saves it after five rapid taps", async () => {
  delete server.head!.answers.details_confirmation;
  server.head!.answers.days_per_week = 2;
  const first = holdResponse();
  const last = holdResponse();
  let firstReleased = false;
  server.beforeSave.mockImplementation(({ days_per_week }) => {
    if (days_per_week === 3 && !firstReleased) return first.held;
    // A concurrent final write could finish before the first response.
    if (days_per_week === 5 && firstReleased) return last.held;
    return Promise.resolve();
  });
  mount();

  const more = await screen.findByRole("button", { name: "More days" });
  const fewer = screen.getByRole("button", { name: "Fewer days" });
  const pace = screen.getByLabelText("Days a week");
  fireEvent.click(more);
  await waitFor(() =>
    expect(server.beforeSave).toHaveBeenCalledWith({ days_per_week: 3 }),
  );

  try {
    for (const button of [more, fewer, more, more]) fireEvent.click(button);
    expect(pace).toHaveTextContent("5");
    await act(async () => {
      firstReleased = true;
      first.release();
    });
    expect(server.head!.answers.days_per_week).toBeLessThan(5);
    expect(pace).toHaveTextContent("5");
    await act(async () => last.release());
    await waitFor(() => expect(server.head!.answers.days_per_week).toBe(5));
    expect(server.beforeSave).toHaveBeenLastCalledWith({ days_per_week: 5 });
    expect(pace).toHaveTextContent("5");
  } finally {
    first.release();
    last.release();
  }
});

it("marks details stale after an upstream edit, keeps later answers, and resumes", async () => {
  const view = mount();
  expect(
    (await screen.findAllByText(/3 months · 5 days/)).length,
  ).toBeGreaterThan(0);
  expect(screen.queryByText("Re-check")).toBeNull();

  const guided = (await screen.findAllByText(/Purpose: For my kids/))
    .map((node) => node.closest<HTMLElement>(".bb-receipt"))
    .find(Boolean)!;
  fireEvent.click(within(guided).getByRole("button", { name: "Edit" }));
  fireEvent.click(await screen.findByRole("button", { name: "Just for fun" }));
  await waitFor(() => expect(server.head!.answers.purpose).toBe("fun"));
  fireEvent.click(screen.getByRole("button", { name: "Everyday uses" }));
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));

  await waitFor(() => expect(screen.getByText("Re-check")).toBeInTheDocument());
  expect(server.head!.answers).toMatchObject({
    purpose: "fun",
    duration: "3m",
    days_per_week: 5,
    lesson_length: "10",
  });

  view.unmount();
  mount();
  expect(await screen.findByText("Re-check")).toBeInTheDocument();
  expect(screen.getAllByText(/3 months · 5 days/).length).toBeGreaterThan(0);

  const details = screen.getByText("Re-check").closest(".bb-receipt")!;
  fireEvent.click(
    within(details as HTMLElement).getByRole("button", { name: "Edit" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Make a plan" }));
  await waitFor(() => expect(screen.queryByText("Re-check")).toBeNull());
});
