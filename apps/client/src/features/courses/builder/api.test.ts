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
