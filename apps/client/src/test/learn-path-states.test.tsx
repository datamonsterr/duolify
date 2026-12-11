import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { server } from "./setup";
import { credentialStore, session } from "../features/accounts/session";
import { createAppRouter } from "../App";
import { quoteAPI } from "../features/pricing/quotes";
import { setLessonTestTracerEnabledForTest } from "../lib/features";

const courseId = "c2222222-2222-4222-8222-222222222222";
type L = { id: string; title: string; goal: string; state: string };
const lesson = (n: number, state: string): L => ({
  id: `l${n}000000-0000-4000-8000-000000000000`,
  title: `Lesson title ${n}`,
  goal: "g",
  state,
});
function course(lessons: L[], extra: object = {}) {
  server.use(
    http.get("*/v1/me", () =>
      HttpResponse.json({
        id: "56d4e614-7665-4f14-b83e-8b5e9bed384a",
        display_name: "Learner",
        locale: "en",
        time_zone: "UTC",
        background: "",
        analytics_opt_out: true,
      }),
    ),
    http.get(`*/v1/courses/${courseId}`, () =>
      HttpResponse.json({
        id: courseId,
        title: "Everyday astronomy",
        description: "d",
        units: [{ id: "u1", title: "Finding bearings", lessons }],
        ...extra,
      }),
    ),
  );
}
function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider
        router={createAppRouter(
          createMemoryHistory({ initialEntries: [`/course/${courseId}`] }),
        )}
      />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  // The old forms stay reachable behind this flag, as in the prepare-quote test.
  localStorage.setItem("duolify.guided.rest", "off");
  setLessonTestTracerEnabledForTest(true);
  await credentialStore.write({
    access_token: "states-access",
    refresh_token: "states-refresh",
    expires_in: 900,
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  setLessonTestTracerEnabledForTest(null);
  Object.defineProperty(navigator, "onLine", {
    value: true,
    configurable: true,
  });
  await credentialStore.write(null);
  session.clear();
});

describe("learn path node states (E22 UI-3)", { timeout: 20000 }, () => {
  it("shows done, current and locked with icons, state text and an unfocusable locked node", async () => {
    course([lesson(1, "done"), lesson(2, "current"), lesson(3, "locked")]);
    mount();
    await screen.findByText("Lesson title 2", {}, { timeout: 5000 });
    const done = screen.getByRole("link", {
      name: /Lesson 1, Lesson title 1, completed/,
    });
    const current = screen.getByRole("link", {
      name: "Start lesson: Lesson title 2",
    });
    expect(done.querySelector('[data-icon="check"]')).toBeTruthy();
    expect(current.querySelector('[data-icon="play"]')).toBeTruthy();
    const locked = screen.getByRole("img", {
      name: /Lesson 3, Lesson title 3, locked/,
    });
    expect(locked.querySelector('[data-icon="lock"]')).toBeTruthy();
    expect(locked.hasAttribute("tabindex")).toBe(false);
    expect(locked.closest("a,button")).toBeNull();
    expect(screen.getByText("Locked")).toBeTruthy();
    expect(screen.getByText("Completed · Review")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[▶✓]/);
    // START sits beside the current node in the same row, not above it.
    const row = current.closest(".node-row")!;
    expect(within(row as HTMLElement).getByText("Start")).toBeTruthy();
  });

  it("unit banner names the unit progress and has Steer and Outline chips", async () => {
    course([lesson(1, "done"), lesson(2, "current"), lesson(3, "locked")]);
    mount();
    await screen.findByText("Lesson title 2", {}, { timeout: 5000 });
    expect(screen.getByText("Unit 1 · 1 of 3 complete")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Steer course" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Outline" })).toBeTruthy();
  });

  it("shows a generating node as non-interactive Preparing text", async () => {
    course([lesson(1, "generating")]);
    mount();
    const node = await screen.findByRole(
      "img",
      { name: /Lesson 1, preparing/ },
      { timeout: 5000 },
    );
    expect(node.querySelector('[data-icon="hourglass"]')).toBeTruthy();
    expect(screen.getByText("Preparing…")).toBeTruthy();
  });

  it("shows needs-credits after a 402 and links the node to credits", async () => {
    course([lesson(1, "ready_to_generate")]);
    vi.spyOn(quoteAPI, "create").mockResolvedValue({
      id: "quote-1",
      pricing_version: "usd-quotes-test",
      action: "lesson_content",
      currency: "USD",
      content_ceiling: 190,
      audio_ceiling: 0,
      daily_free_eligible: false,
      expires_at: new Date(Date.now() + 600000).toISOString(),
      accepted: false,
    });
    vi.spyOn(quoteAPI, "accept").mockResolvedValue({ accepted: true });
    server.use(
      http.post("*/v1/lessons/*/prepare", () =>
        HttpResponse.json({ error: "insufficient_credits" }, { status: 402 }),
      ),
    );
    mount();
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Prepare lesson" },
        { timeout: 5000 },
      ),
    );
    await screen.findByRole("dialog");
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Accept quote terms" },
        { timeout: 5000 },
      ),
    );
    const node = await screen.findByRole("link", { name: /needs credits/i });
    expect(node.getAttribute("href")).toBe("/credits");
    expect(node.querySelector('[data-icon="gem"]')).toBeTruthy();
    expect(screen.getByText("Needs credits · Top up")).toBeTruthy();
  });

  it("shows failed after a server error and retries from the node", async () => {
    course([lesson(1, "ready_to_generate")]);
    vi.spyOn(quoteAPI, "create").mockResolvedValue({
      id: "quote-1",
      pricing_version: "usd-quotes-test",
      action: "lesson_content",
      currency: "USD",
      content_ceiling: 10,
      audio_ceiling: 0,
      daily_free_eligible: false,
      expires_at: new Date(Date.now() + 600000).toISOString(),
      accepted: false,
    });
    vi.spyOn(quoteAPI, "accept").mockResolvedValue({ accepted: true });
    server.use(
      http.post("*/v1/lessons/*/prepare", () =>
        HttpResponse.json({ error: "boom" }, { status: 500 }),
      ),
    );
    mount();
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Prepare lesson" },
        { timeout: 5000 },
      ),
    );
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Accept quote terms" },
        { timeout: 5000 },
      ),
    );
    const node = await screen.findByRole("button", {
      name: /preparation failed/i,
    });
    expect(node.querySelector('[data-icon="warning"]')).toBeTruthy();
    expect(screen.getByText("Preparation failed · Retry")).toBeTruthy();
    fireEvent.click(node);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
  });

  it("shows offline for an unsaved lesson and keeps saved ones open", async () => {
    Object.defineProperty(navigator, "onLine", {
      value: false,
      configurable: true,
    });
    course([lesson(1, "done"), lesson(2, "current")]);
    mount();
    await screen.findByText("Lesson title 2", {}, { timeout: 5000 });
    const node = screen.getByRole("img", {
      name: /Lesson 2, Lesson title 2, not saved offline/,
    });
    expect(node.querySelector('[data-icon="offline"]')).toBeTruthy();
    expect(node.hasAttribute("tabindex")).toBe(false);
    expect(
      screen.getAllByText("Not saved offline · Connect to open").length,
    ).toBe(2);
  });

  it("keeps Ask tutor in the header and moves the four actions into the course menu", async () => {
    course([lesson(1, "current")]);
    mount();
    await screen.findByText("Lesson title 1", {}, { timeout: 5000 });
    expect(screen.getByRole("button", { name: "Ask the tutor" })).toBeTruthy();
    for (const name of [
      /Share course/,
      /Preview publication draft/,
      /Course Cast/,
      /Download library/,
    ])
      expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Course actions" }));
    const menu = screen.getByRole("menu");
    for (const name of [
      /Share course/,
      /Preview publication draft/,
      /Course Cast/,
      /Download library/,
    ])
      expect(within(menu).getByRole("menuitem", { name })).toBeTruthy();
  });

  it("has exactly one primary: the current node", async () => {
    course([lesson(1, "done"), lesson(2, "current"), lesson(3, "locked")]);
    mount();
    await screen.findByText("Lesson title 2", {}, { timeout: 5000 });
    const main = document.querySelector("main") ?? document.body;
    expect(
      main.querySelectorAll(".duo-button.primary, .btn:not(.sec):not(.vio)")
        .length,
    ).toBe(0);
    expect(main.querySelectorAll(".node.current").length).toBe(1);
  });
});
