import { describe, expect, it } from "vitest";
import { migrateBuilderRecovery, createBuilderSessionStore } from "./api";
import type { BuilderSession } from "./api";

const snapshot = (revision: number): BuilderSession => ({
  schema_version: 1,
  session_id: "session",
  revision,
  state: "guided",
  stage: 1,
  answers: { topic: `head-${revision}` },
  checkpoint_revisions: { topic: revision },
  turns: [],
  plan_revision: 0,
  plan_id: null,
  job_id: null,
  course_id: null,
  selected_preview_version_id: null,
  expires_at: "2099-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

describe("builder session recovery", () => {
  it("builder_resume_schema_migration", () => {
    expect(
      migrateBuilderRecovery({ schema_version: 1, session: snapshot(2) }),
    ).toEqual(snapshot(2));
    expect(
      migrateBuilderRecovery({ schema_version: 99, session: snapshot(2) }),
    ).toBeNull();
    expect(
      migrateBuilderRecovery({ schema_version: 1, session: { revision: 2 } }),
    ).toBeNull();
  });
  it("stale_session_update_preserves_head", async () => {
    let head = snapshot(2);
    const store = createBuilderSessionStore({
      owner: "learner",
      sessionId: "session",
      request: async <T>(_path: string, method: string) => {
        if (method === "PUT") {
          head = snapshot(3);
          throw { status: 409, details: head };
        }
        return head as T;
      },
    });
    expect(await store.load()).toEqual(snapshot(2));
    await expect(store.save({ topic: "stale" })).rejects.toMatchObject({
      status: 409,
    });
    expect(store.current()).toEqual(snapshot(3));
  });
  it("retries only the latest pace edit with the current server revision", async () => {
    let head = snapshot(2);
    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const writes: [unknown, string | undefined][] = [];
    const store = createBuilderSessionStore({
      owner: "pace-learner",
      sessionId: "session",
      request: async <T>(
        _path: string,
        method: string,
        body?: unknown,
        headers?: Record<string, string>,
      ) => {
        if (method === "PUT") {
          const { answers } = body as { answers: Record<string, unknown> };
          writes.push([answers.duration, headers?.["If-Match"]]);
          if (writes.length === 1) await firstResponse;
          head = snapshot(head.revision + 1);
          if (writes.length <= 2) throw { status: 409, details: head };
          head.answers = { ...head.answers, ...answers };
        }
        return structuredClone(head) as T;
      },
    });
    await store.load();
    const older = store.save({ duration: "2w" }, "duration");
    await Promise.resolve();
    const latest = store.save({ duration: "3m" }, "duration");
    releaseFirst();
    await Promise.all([older, latest]);
    expect(writes).toEqual([
      ["2w", '"2"'],
      ["3m", '"3"'],
      ["3m", '"4"'],
    ]);
    expect(head.answers).toEqual({ topic: "head-5", duration: "3m" });
  });
  it("keeps the newer session when a recovered save replays an older response", async () => {
    const saved = snapshot(3);
    const newer = snapshot(4);
    let head = snapshot(2);
    const store = createBuilderSessionStore({
      owner: "recovering-learner",
      sessionId: "session",
      request: async <T>(_path: string, method: string) => {
        if (method === "GET") return head as T;
        if (head.revision === 2) {
          head = newer;
          throw { status: 0 };
        }
        return saved as T;
      },
    });
    await store.load();
    await expect(store.save({ duration: "2w" }, "duration")).rejects.toEqual({
      status: 0,
    });
    await store.load();
    await expect(store.flush()).resolves.toEqual(newer);
    expect(store.current()).toEqual(newer);
    expect(store.pendingAnswers()).toEqual({});
  });
  it("uses server state over cached state and forgets an expired or erased session", async () => {
    const store = createBuilderSessionStore({
      owner: "learner",
      sessionId: "session",
      request: async <T>() => snapshot(4) as T,
    });
    expect(await store.load()).toEqual(snapshot(4));
    const erased = createBuilderSessionStore({
      owner: "learner",
      sessionId: "session",
      request: async () => {
        throw { status: 404 };
      },
    });
    expect(await erased.load()).toBeNull();
    expect(erased.current()).toBeNull();
  });
});
