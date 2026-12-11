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
import { APPROVE_ROUTED } from "./flags";
import { outline, plannedSession } from "./plan_card_fixtures";

type Call = {
  path: string;
  method: string;
  body: unknown;
  headers?: Record<string, string>;
};
const blockNext = vi.hoisted(() => ({ on: false }));
const server = vi.hoisted(() => ({
  head: null as BuilderSession | null,
  calls: [] as Call[],
  approve: false,
}));
const deck = (id: string, n: number, word: string) => ({
  version_id: id,
  version_number: n,
  course_id: "course-1",
  plan_revision: 1,
  slide_count: 2,
  duration_ms: 6000,
  manifest_ref: `previews/${id}`,
  slides: [
    {
      slide_id: "a",
      html: `<div id=root>${word} A</div>`,
      duration_ms: 3000,
      narration: `${word} first narration`,
    },
    {
      slide_id: "b",
      html: `<div id=root>${word} B</div>`,
      duration_ms: 3000,
      narration: `${word} second narration`,
    },
  ],
});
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
      if (path === "/v1/courses/course-1")
        return { units: [{ lessons: [{ id: "first-lesson" }] }] };
      if (path === "/v1/pricing")
        return { actions: { outline: { credits: 7 } } };
      if (path.endsWith("/approve") && server.approve && server.head) {
        server.head.state = "building";
        server.head.approved_at = "2026-12-03T00:00:00Z";
        server.head.revision += 1;
      }
      if (path.endsWith("/revisions") && blockNext.on)
        throw Object.assign(new Error("blocked"), {
          status: 422,
          details: {
            error: "input_blocked",
            reason_code: "unsafe",
            safe_response: "Let's keep feedback about the lesson.",
          },
        });
      if (path.endsWith("/plan") && method === "GET")
        return structuredClone(outline);
      if (path.endsWith("/previews"))
        return {
          session_id: "s1",
          head_version_id: "v-2",
          selected_version_id: server.head?.selected_preview_version_id,
          versions: [1, 2].map((n) => ({
            version_id: `v-${n}`,
            version_number: n,
            base_version_id: n === 1 ? null : "v-1",
            plan_revision: 1,
            stale: false,
            slide_count: 2,
            duration_ms: 6000,
          })),
        };
      if (path.includes("/previews/v-1")) return deck("v-1", 1, "Alpha");
      if (path.includes("/previews/v-2")) return deck("v-2", 2, "Beta");
      if (path.endsWith("/selection") && server.head) {
        server.head.selected_preview_version_id = (
          body as { version_id: string }
        ).version_id;
        server.head.revision += 1;
      }
      return structuredClone(server.head);
    },
  },
}));

import { CourseBuilder } from "./CourseBuilder";

const action = (id: string, kind: string, target: string) => ({
  action_id: id,
  kind,
  expected_session_revision: 8,
  target_ids: [target],
});
function readyV2(): BuilderSession {
  const head = plannedSession();
  head.state = "preview_ready";
  head.stage = 4;
  head.revision = 8;
  head.course_id = "course-1";
  head.selected_preview_version_id = "v-2";
  head.head_preview_version_id = "v-2";
  head.turns = [
    ...head.turns,
    {
      schema_version: 1,
      session_id: "s1",
      session_revision: 8,
      turn_id: "turn-ready",
      blocks: [
        {
          block_id: "block-diff",
          type: "preview.diff",
          payload_version: 1,
          payload: {
            base_version_id: "v-1",
            version_id: "v-2",
            changes: [
              { kind: "removed", slide_ids: ["a"], summary: "6 slides to 5" },
              { kind: "added", slide_ids: ["b"], summary: "A balcony example" },
              { kind: "kept", slide_ids: [], summary: "Quiz kept" },
            ],
          },
          actions: [action("action-open-diff", "open_preview", "v-2")],
        },
        {
          block_id: "block-preview",
          type: "preview.lesson",
          payload_version: 1,
          payload: {
            course_id: "course-1",
            plan_revision: 1,
            version_id: "v-2",
            version_number: 2,
            manifest_ref: "previews/v-2",
            slide_count: 2,
            duration_ms: 6000,
            stale: false,
          },
          actions: [
            action("action-open-v2", "open_preview", "v-2"),
            action("action-revise-v2", "request_revision", "v-2"),
          ],
        },
      ],
    } as never,
  ];
  return head;
}
const call = (suffix: string) =>
  server.calls.find((c) => c.path.endsWith(suffix) && c.method !== "GET");

beforeEach(() => {
  localStorage.clear();
  server.calls = [];
  blockNext.on = false;
  server.approve = false;
  server.head = readyV2();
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
const mount = (approveRouted = false) =>
  render(
    <CourseBuilder
      owner="owner"
      sessionId="s1"
      onClose={() => {}}
      approveRouted={approveRouted}
    />,
  );

it("labels the diff, offers the design's chips and plays the selected version", async () => {
  mount();
  const panel = await screen.findByRole("region", {
    name: "Lesson 1 preview",
  });
  await waitFor(() => expect(panel).toHaveTextContent("Lesson 1 · Stars · v2"));
  expect(screen.getByText("Beta first narration")).toBeInTheDocument();
  expect(screen.getByText("Motion HTML")).toBeInTheDocument();
  expect(
    screen.getByText(/Lesson 1 is ready \(version 2\)/),
  ).toBeInTheDocument();
  // The wire kind `removed` reads "Shorter".
  expect(screen.getAllByText("Shorter").length).toBeGreaterThan(0);
  const quick = screen.getByRole("group", {
    name: "Quick changes · choose any",
  });
  for (const label of [
    "Shorter",
    "More examples",
    "Simpler words",
    "Warmer voice",
    "Harder quiz",
  ])
    expect(within(quick).getByRole("button", { name: label })).toBeVisible();
  // Update is free: it never advertises a price.
  expect(screen.queryByText(/credits/i)).toBeNull();
  expect(screen.getByRole("button", { name: "Update lesson" })).toBeDisabled();
});

it("switches to v1: selection is saved, v1's manifest plays, nothing records progress", async () => {
  mount();
  const group = await screen.findByRole("group", { name: "Version" });
  const v1 = within(group).getByRole("button", { name: "v1" });
  expect(within(group).getByRole("button", { name: "v2" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(v1);
  await waitFor(() => expect(call("/selection")).toBeTruthy());
  expect(call("/selection")).toMatchObject({
    method: "PUT",
    body: { version_id: "v-1" },
    headers: { "If-Match": '"8"' },
  });
  expect(await screen.findByText("Alpha first narration")).toBeInTheDocument();
  expect(v1).toHaveAttribute("aria-pressed", "true");
  expect(server.calls.some((c) => c.path.endsWith("/previews/v-1"))).toBe(true);
  // Playing the preview touches nothing but builder-session reads and the free selection.
  fireEvent.click(screen.getByRole("button", { name: "Play preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  expect(screen.getByText("Alpha second narration")).toBeInTheDocument();
  for (const c of server.calls)
    expect(c.path).toMatch(/^\/v1\/builder-sessions\/s1/);
  expect(
    server.calls.some((c) => /progress|complet|xp|sync/i.test(c.path)),
  ).toBe(false);
  // Updating the older version is not offered: a revision refines the latest one.
  expect(screen.getByRole("button", { name: "Update lesson" })).toBeDisabled();
  expect(screen.getByText(/Switch to the latest version/)).toBeInTheDocument();
});

it("sends chips and composer text together, based on the head version", async () => {
  mount();
  await screen.findByRole("group", { name: "Version" });
  fireEvent.click(screen.getByRole("button", { name: "More examples" }));
  fireEvent.click(screen.getByRole("button", { name: "Shorter" }));
  expect(screen.getByRole("button", { name: "Shorter" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "Keep it friendly." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Update lesson" }));
  await waitFor(() => expect(call("/revisions")).toBeTruthy());
  expect(call("/revisions")).toMatchObject({
    method: "POST",
    body: {
      action_id: "action-revise-v2",
      base_version_id: "v-2",
      feedback: { chips: ["short", "ex"], text: "Keep it friendly." },
    },
    headers: { "If-Match": '"8"' },
  });
  expect(call("/revisions")?.headers?.["Idempotency-Key"]).toBeTruthy();
});

it("the approve route is on by default", () => {
  expect(APPROVE_ROUTED).toBe(true);
});

it("removes the credit badge on approval and offers the first lesson after the build", async () => {
  server.approve = true;
  mount(true);
  const header = within(
    (await screen.findByRole("heading", { name: "New course" })).closest(
      "header",
    )!,
  );
  expect(await header.findByText(/Approve.*7 credits/)).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "Approve · build the rest" }),
  );
  await waitFor(() => expect(header.queryByText(/credits|free/i)).toBeNull());
  expect(screen.getByText("4 of 5 done")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Start lesson 1" })).toBeNull();

  const head = server.head!;
  head.state = "built";
  head.revision += 1;
  fireEvent(window, new Event("online"));
  const start = await screen.findByRole("link", { name: "Start lesson 1" });
  expect(start).toHaveClass("duo-button", "primary");
  expect(start).toHaveAttribute(
    "href",
    "/lesson/first-lesson?returnTo=%2Fcourse%2Fcourse-1",
  );
  expect(screen.getByText("5 of 5 done")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Checkpoints 10/10" }),
  ).toBeVisible();
  expect(header.queryByText(/credits|free/i)).toBeNull();
});

it("approve stays disabled until the route exists, then names the selected version", async () => {
  const { unmount } = mount(false);
  const approve = await screen.findByRole("button", {
    name: "Approve · build the rest",
  });
  expect(approve).toBeDisabled();
  fireEvent.click(approve);
  expect(call("/approve")).toBeUndefined();
  unmount();
  cleanup();

  server.calls = [];
  server.head = readyV2();
  server.head.selected_preview_version_id = "v-1";
  mount(true);
  const ready = await screen.findByRole("button", {
    name: "Approve · build the rest",
  });
  await waitFor(() => expect(ready).toBeEnabled());
  fireEvent.click(ready);
  await waitFor(() => expect(call("/approve")).toBeTruthy());
  expect(call("/approve")).toMatchObject({
    method: "POST",
    body: {
      action_id: expect.any(String),
      version_id: "v-1",
      plan_id: "plan-1",
    },
  });
});

it("a blocked revision keeps chips and text, shows the safe response and offers no retry", async () => {
  blockNext.on = true;
  mount();
  await screen.findByRole("group", { name: "Version" });
  fireEvent.click(screen.getByRole("button", { name: "Shorter" }));
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "something unsafe" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Update lesson" }));
  expect(
    await screen.findByText("Let's keep feedback about the lesson."),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Message")).toHaveValue("something unsafe");
  expect(screen.getByRole("button", { name: "Shorter" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
