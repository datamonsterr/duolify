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
import { outline, plannedSession } from "./plan_card_fixtures";

const server = vi.hoisted(() => ({
  head: null as BuilderSession | null,
  calls: [] as {
    path: string;
    method: string;
    body: unknown;
    headers?: Record<string, string>;
  }[],
}));
vi.mock("../../accounts/session", () => ({
  session: {
    current: () => ({ id: "owner" }),
    request: async (
      path: string,
      method: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) => {
      server.calls.push({ path, method, body, headers });
      if (path.endsWith("/plan") && method === "GET")
        return structuredClone(outline);
      if (path.endsWith("/create")) {
        server.head!.course_id = "course-1";
        server.head!.state = "creating";
        server.head!.revision += 1;
      }
      return structuredClone(server.head);
    },
  },
}));

import { CourseBuilder } from "./CourseBuilder";

beforeEach(() => {
  localStorage.clear();
  server.calls = [];
  server.head = plannedSession();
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

it("card shows the saved plan, outline fills the preview panel", async () => {
  mount();
  expect(await screen.findByText("My plan")).toBeInTheDocument();
  expect(screen.getByText(/3 units · 14 lessons/)).toBeInTheDocument();
  const panel = await screen.findByRole("region", { name: "Course outline" });
  expect(within(panel).getByText("Seeing the sky")).toBeInTheDocument();
  expect(within(panel).getByText("2 lessons")).toBeInTheDocument();
  expect(within(panel).getByText("1 lesson")).toBeInTheDocument();
  expect(screen.getAllByText("Plan approved").length).toBeGreaterThan(0);
});

it("Create course posts the plan-bound request with the session revision", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Create course" }));
  await waitFor(() =>
    expect(server.calls.some((c) => c.path.endsWith("/create"))).toBe(true),
  );
  const call = server.calls.find((c) => c.path.endsWith("/create"))!;
  expect(call.path).toBe("/v1/builder-sessions/s1/create");
  expect(call.method).toBe("POST");
  expect(call.body).toEqual({
    action_id: "action-create_course",
    plan_id: "plan-1",
    plan_revision: 1,
  });
  expect(call.headers?.["If-Match"]).toBe('"7"');
  expect(call.headers?.["Idempotency-Key"]).toBeTruthy();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Create course" })).toBeNull(),
  );
});

it("a changed detail marks the plan and outline stale and disables Create", async () => {
  server.head!.answers.purpose = "fun";
  server.head!.checkpoint_revisions.purpose = 2;
  mount();
  const button = await screen.findByRole("button", { name: "Create course" });
  expect(button).toBeDisabled();
  expect(await screen.findByText("Out of date")).toBeInTheDocument();
});

it("Change details reopens the details step", async () => {
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "Change details" }),
  );
  expect(
    await screen.findByRole("button", { name: "Make a plan" }),
  ).toBeInTheDocument();
});
