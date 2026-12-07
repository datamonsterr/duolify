import { beforeEach, describe, expect, it } from "vitest";
import { createBuilderSessionStore, type BuilderSession } from "./api";
import { clearBuilderSessionRecovery } from "./recovery";

// #528: a reload while one answer save is still in flight must not drop the pace and style
// edits queued behind it. The fake server mirrors the API: per-key merge, If-Match revision and
// Idempotency-Key replay. Each PUT can be held open so the race is deterministic.

type Put = {
  answers: Record<string, unknown>;
  match: string;
  key: string;
  release: () => void;
};

function fakeServer() {
  let head: BuilderSession = {
    schema_version: 1,
    session_id: "session",
    revision: 4,
    state: "details",
    stage: 2,
    answers: {
      topic: "Learn the night sky for stargazing with a small telescope",
      purpose: "fun",
      focus_topics: ["basics"],
      duration: "2w",
    },
    checkpoint_revisions: {},
    turns: [],
    plan_revision: 0,
    plan_id: null,
    job_id: null,
    course_id: null,
    selected_preview_version_id: null,
    expires_at: "2099-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  const replays = new Map<string, BuilderSession>();
  const puts: Put[] = [];
  let hold = false;
  const apply = (put: Omit<Put, "release">) => {
    const known = replays.get(put.key);
    if (known) return structuredClone(known);
    if (put.match !== `"${head.revision}"`)
      throw { status: 409, details: structuredClone(head) };
    head = {
      ...head,
      revision: head.revision + 1,
      answers: { ...head.answers, ...put.answers },
    };
    replays.set(put.key, structuredClone(head));
    return structuredClone(head);
  };
  // Each page gets its own transport; `abandon` models a reload: the page stops listening, but
  // a request the browser already sent may still reach the server later (or never).
  function page() {
    let open = true;
    const request = async <T>(
      _path: string,
      method: string,
      body?: unknown,
      headers?: Record<string, string>,
    ): Promise<T> => {
      if (method === "GET") return structuredClone(head) as T;
      if (method === "POST") {
        // A step (confirm-details): bound to the revision it saw, answers untouched.
        if (headers?.["If-Match"] !== `"${head.revision}"`)
          throw { status: 409, details: structuredClone(head) };
        head = { ...head, revision: head.revision + 1 };
        return structuredClone(head) as T;
      }
      const put = {
        answers: (body as { answers: Record<string, unknown> }).answers,
        match: headers?.["If-Match"] ?? "",
        key: headers?.["Idempotency-Key"] ?? "",
      };
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      puts.push({ ...put, release });
      if (hold) await gate;
      const result = apply(put);
      if (!open) return new Promise<T>(() => {}); // the reloaded page never sees it
      return result as T;
    };
    return { request, abandon: () => (open = false) };
  }
  return {
    page,
    puts,
    head: () => head,
    hold: (value: boolean) => (hold = value),
    /** Another device saves an answer. */
    elsewhere: (answers: Record<string, unknown>) =>
      apply({ answers, match: `"${head.revision}"`, key: crypto.randomUUID() }),
  };
}

const store = (
  request: ReturnType<ReturnType<typeof fakeServer>["page"]>["request"],
) =>
  createBuilderSessionStore({
    owner: "learner",
    sessionId: "session",
    request,
  });

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i++) await tick();
  expect(check()).toBe(true);
}

async function rapidDetails(server: ReturnType<typeof fakeServer>) {
  const first = server.page();
  const before = store(first.request);
  await before.load();
  // The 3 min choice is slow to answer; Fewer days ×3 and Quick quizzes + Continue queue behind it.
  server.hold(true);
  void before.save({ lesson_length: "3" }, "lesson_length").catch(() => {});
  await tick();
  for (const days of [3, 2, 1])
    void before.save({ days_per_week: days }, "days_per_week").catch(() => {});
  void before
    .save({ lesson_styles: ["quiz"] }, "lesson_styles")
    .catch(() => {});
  await tick();
  expect(before.pendingAnswers()).toMatchObject({
    days_per_week: 1,
    lesson_styles: ["quiz"],
  });
  first.abandon(); // reload while the lesson length PUT is still in flight
  return { inflight: server.puts.slice() };
}

async function reload(server: ReturnType<typeof fakeServer>) {
  server.hold(false);
  const after = store(server.page().request);
  await after.load();
  await after.flush();
  return after;
}

describe("builder answers survive a reload during queued saves (#528)", () => {
  beforeEach(() => clearBuilderSessionRecovery());

  it("keeps 1 day/week and Quick quizzes when the in-flight save never lands", async () => {
    const server = fakeServer();
    await rapidDetails(server);
    const after = await reload(server);
    expect(server.head().answers).toMatchObject({
      lesson_length: "3",
      days_per_week: 1,
      lesson_styles: ["quiz"],
    });
    expect(after.current()?.answers).toMatchObject({
      days_per_week: 1,
      lesson_styles: ["quiz"],
    });
  });

  it("keeps them when the abandoned save lands after the reloaded page replays it", async () => {
    const server = fakeServer();
    const { inflight } = await rapidDetails(server);
    await reload(server);
    inflight.forEach((put) => put.release()); // the old page's request arrives late
    await tick();
    expect(server.head().answers).toMatchObject({
      lesson_length: "3",
      days_per_week: 1,
      lesson_styles: ["quiz"],
    });
  });

  it("keeps them when the abandoned save lands before the reload replays it", async () => {
    const server = fakeServer();
    const { inflight } = await rapidDetails(server);
    inflight.forEach((put) => put.release());
    await tick();
    await reload(server);
    expect(server.head().answers).toMatchObject({
      lesson_length: "3",
      days_per_week: 1,
      lesson_styles: ["quiz"],
    });
  });

  it("keeps the style when the pace save is the one in flight at reload", async () => {
    const server = fakeServer();
    const first = server.page();
    const before = store(first.request);
    await before.load();
    server.hold(true);
    void before.save({ days_per_week: 1 }, "days_per_week").catch(() => {});
    await tick();
    void before
      .save({ lesson_styles: ["quiz"] }, "lesson_styles")
      .catch(() => {});
    await tick();
    first.abandon();
    await reload(server);
    expect(server.head().answers).toMatchObject({
      days_per_week: 1,
      lesson_styles: ["quiz"],
    });
  });

  it("sends journaled edits after a conflicted replay, and no step replays them later", async () => {
    const server = fakeServer();
    const first = server.page();
    const before = store(first.request);
    await before.load();
    server.hold(true);
    void before.save({ days_per_week: 3 }, "days_per_week").catch(() => {});
    await tick();
    void before.save({ days_per_week: 1 }, "days_per_week").catch(() => {});
    await tick();
    first.abandon(); // the in-flight 3 never lands
    server.hold(false);
    server.elsewhere({ duration: "1m" }); // so its replay conflicts
    const after = store(server.page().request);
    await after.load();
    await after.flush().catch(() => {});
    expect(server.head().answers).toMatchObject({ days_per_week: 1 });
    const confirmed = await after.step("confirm-details");
    const puts = server.puts.length;
    await after.flush();
    await after.step("plan");
    expect(server.puts.length, "nothing replayed after the step").toBe(puts);
    expect(server.head().revision).toBeGreaterThan(confirmed.revision);
    expect(server.head().answers.days_per_week).toBe(1);
  });

  it("keeps a field's final value when it returns to an earlier value", async () => {
    const server = fakeServer();
    const first = server.page();
    const before = store(first.request);
    await before.load();
    server.hold(true);
    void before.save({ notes: "slow" }).catch(() => {});
    await tick();
    for (const id of ["a", "b", "a"])
      void before.save({ character_id: id }).catch(() => {});
    server.puts[0].release(); // the first character save is now in flight
    await until(() => server.puts.length === 2);
    server.puts[1].release(); // and then the second
    await until(() => server.puts.length === 3);
    first.abandon(); // reload while "b" is in flight
    await reload(server);
    expect(server.head().answers.character_id).toBe("a");
  });

  it("a step that drains queued edits leaves nothing for the saves behind it to resend", async () => {
    const server = fakeServer();
    const page = server.page();
    const live = store(page.request);
    await live.load();
    server.hold(true);
    void live.save({ notes: "slow" }).catch(() => {});
    await tick();
    const step = live.step("confirm-details");
    const a = live.save({ character_id: "a" });
    const b = live.save({ character_id: "b" });
    server.hold(false);
    server.puts[0].release();
    await step;
    const afterStep = server.puts.length;
    await Promise.all([a, b]);
    expect(server.puts.length, "no write after the step").toBe(afterStep);
    expect(server.head().answers.character_id).toBe("b");
  });

  it("forgets edits made before a load the server refuses", async () => {
    const server = fakeServer();
    let refuse = true;
    const page = server.page();
    const live = store(async <T>(...args: Parameters<typeof page.request>) => {
      if (refuse && args[1] === "GET") throw { status: 401 };
      return page.request<T>(...args);
    });
    await expect(live.save({ notes: "draft" })).rejects.toThrow();
    refuse = false;
    await live.load();
    await live.flush();
    expect(server.head().answers.notes).toBeUndefined();
    expect(live.pendingAnswers()).toEqual({});
  });
});
