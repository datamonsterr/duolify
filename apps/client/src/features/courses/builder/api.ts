import type { BuilderTurn } from "./protocol";
import { memory, prefix } from "./recovery";
export { clearBuilderSessionRecovery } from "./recovery";

export type BuilderSession = {
  schema_version: 1;
  session_id: string;
  revision: number;
  state: string;
  stage: number;
  answers: Record<string, unknown>;
  checkpoint_revisions: Record<string, number>;
  turns: BuilderTurn[];
  plan_revision: number;
  plan_id: string | null;
  job_id: string | null;
  course_id: string | null;
  selected_preview_version_id: string | null;
  /** The newest version; a revision always refines it. Absent before the first preview. */
  head_preview_version_id?: string | null;
  approved_at?: string | null;
  expires_at: string | null;
  updated_at: string;
};

export type BuilderSessionRequest = <T>(
  path: string,
  method: "GET" | "POST" | "PUT",
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<T>;

type Pending = {
  answers: Record<string, unknown>;
  revision: number;
  key: string;
  conflicted?: boolean;
};
type Recovery = {
  schema_version: 1;
  session: BuilderSession;
  pending?: Pending;
  /** Answers saved on screen but still waiting behind another request. Journaled when the
   * learner makes them, so a reload replays them after `pending` instead of dropping them. */
  queued?: Record<string, unknown>;
};
const stored = memory as Map<string, Recovery>;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Cache formats are explicitly versioned; unknown or corrupt copies are discarded.
 * Stored turn versions remain untouched so protocol.ts can provide safe fallback. */
export function migrateBuilderRecovery(value: unknown): BuilderSession | null {
  if (!record(value) || value.schema_version !== 1 || !record(value.session))
    return null;
  const s = value.session;
  if (
    s.schema_version !== 1 ||
    typeof s.session_id !== "string" ||
    !Number.isSafeInteger(s.revision) ||
    Number(s.revision) < 1 ||
    typeof s.state !== "string" ||
    !Number.isInteger(s.stage) ||
    Number(s.stage) < 1 ||
    Number(s.stage) > 4 ||
    !record(s.answers) ||
    !record(s.checkpoint_revisions) ||
    !Array.isArray(s.turns) ||
    !Number.isSafeInteger(s.plan_revision) ||
    typeof s.updated_at !== "string" ||
    ![s.plan_id, s.job_id, s.course_id, s.selected_preview_version_id].every(
      (v) => v === null || typeof v === "string",
    ) ||
    !(
      s.expires_at === null ||
      (typeof s.expires_at === "string" &&
        Date.parse(s.expires_at) > Date.now())
    )
  )
    return null;
  return s as BuilderSession;
}

function read(key: string): Recovery | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (migrateBuilderRecovery(value)) return value as Recovery;
  } catch {
    /* Storage may be denied or corrupt. */
  }
  const cached = stored.get(key);
  return migrateBuilderRecovery(cached) ? (cached ?? null) : null;
}
function write(key: string, value: Recovery | null) {
  if (value) stored.set(key, structuredClone(value));
  else stored.delete(key);
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {
    /* Recovery remains available in memory. */
  }
}
const statusOf = (error: unknown) =>
  record(error) ? Number(error.status ?? 0) : 0;

export async function createBuilderSession(
  request: BuilderSessionRequest,
  key: string,
) {
  return request<BuilderSession>(
    "/v1/builder-sessions",
    "POST",
    {},
    { "Idempotency-Key": key },
  );
}

/** Offline replays retain their original revision and key. A fresh Details edit
 * can retry against the server head while it is still the latest for its field. */
export function createBuilderSessionStore({
  owner,
  sessionId,
  request,
}: {
  owner: string;
  sessionId: string;
  request: BuilderSessionRequest;
}) {
  const key = `${prefix}${owner}:${sessionId}`;
  const path = `/v1/builder-sessions/${encodeURIComponent(sessionId)}`;
  let cached = read(key);
  if (cached?.session.session_id !== sessionId) cached = null;
  let queue: Promise<unknown> = Promise.resolve();
  const detailEdits = new Map<string, { value: unknown }>();
  // Which save last journaled each queued field: a write takes over only the fields it owns.
  const owners = new Map<string, number>();
  let saves = 0;
  // Saves up to this number were sent by a drain; they need not write again when their turn comes.
  let drained = 0;
  // Edits made before the first snapshot loads; journaled with it.
  let early: Record<string, unknown> | undefined;
  const remember = (
    session: BuilderSession,
    pending?: Pending,
    queued = cached?.queued,
  ) => {
    if (early) {
      queued = { ...queued, ...early };
      early = undefined;
    }
    cached = {
      schema_version: 1,
      session,
      ...(pending ? { pending } : {}),
      ...(queued && Object.keys(queued).length ? { queued } : {}),
    };
    write(key, cached);
    return structuredClone(session);
  };
  const forget = () => {
    cached = null;
    early = undefined;
    owners.clear();
  };
  // Journal an edit before it waits for its turn in the queue (#528).
  const enqueue = (answers: Record<string, unknown>) => {
    const id = ++saves;
    for (const field of Object.keys(answers)) owners.set(field, id);
    if (!cached) early = { ...early, ...structuredClone(answers) };
    else {
      cached.queued = { ...cached.queued, ...structuredClone(answers) };
      write(key, cached);
    }
    return id;
  };
  async function load(): Promise<BuilderSession | null> {
    try {
      const head = await request<BuilderSession>(path, "GET");
      return remember(head, cached?.pending);
    } catch (error) {
      const status = statusOf(error);
      if (status === 404 || status === 401 || status === 403) {
        forget();
        write(key, null);
        return null;
      }
      if (
        (status === 0 || status >= 500) &&
        cached &&
        migrateBuilderRecovery(cached)
      )
        return structuredClone(cached.session);
      throw error;
    }
  }
  async function flush(): Promise<BuilderSession | null> {
    const pending = cached?.pending;
    if (!pending || pending.conflicted) return cached?.session ?? null;
    try {
      const saved = await request<BuilderSession>(
        path,
        "PUT",
        { answers: pending.answers },
        {
          "If-Match": `"${pending.revision}"`,
          "Idempotency-Key": pending.key,
        },
      );
      // An idempotent retry can return its original response after a newer GET.
      const head = cached?.session;
      return remember(head && head.revision > saved.revision ? head : saved);
    } catch (error) {
      if (statusOf(error) === 409) {
        const head = record(error) ? error.details : undefined;
        if (migrateBuilderRecovery({ schema_version: 1, session: head })) {
          remember(head as BuilderSession, { ...pending, conflicted: true });
        } else {
          const canonical = await load();
          if (canonical) remember(canonical, { ...pending, conflicted: true });
        }
      } else if ([401, 403, 404].includes(statusOf(error))) {
        forget();
        write(key, null);
      }
      throw error;
    }
  }
  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next;
    return next;
  }
  /** `owned` maps each field to the save that journaled it; a newer save keeps its entry. */
  async function writeAnswers(
    answers: Record<string, unknown>,
    owned: Map<string, number | undefined>,
  ) {
    if (!cached) throw new Error("Builder session unavailable");
    const queued = { ...cached.queued };
    for (const field of Object.keys(answers))
      if (owners.get(field) === owned.get(field)) {
        delete queued[field];
        owners.delete(field);
      }
    remember(
      cached.session,
      {
        answers: structuredClone(answers),
        revision: cached.session.revision,
        key: crypto.randomUUID(),
      },
      queued,
    );
    return (await flush())!;
  }
  /** Replay the in-flight write, then send the journaled edits against the head it returns. A
   * conflicted replay already holds the canonical head; the newer journaled edits still go,
   * like a fresh Details edit after a conflict, so no later step can replay them over itself. */
  async function drain(): Promise<BuilderSession | null> {
    let conflict: unknown;
    let head: BuilderSession | null = null;
    try {
      head = await flush();
    } catch (error) {
      if (statusOf(error) !== 409) throw error;
      conflict = error;
    }
    const queued = cached?.queued;
    if (queued && (!cached?.pending || cached.pending.conflicted)) {
      drained = saves;
      head = await writeAnswers(
        queued,
        new Map(Object.keys(queued).map((field) => [field, owners.get(field)])),
      );
    }
    if (conflict) throw conflict;
    return head;
  }
  function transition(method: "POST" | "PUT", name: string, body: unknown) {
    return serialize(async () => {
      if (!cached) await load();
      if (!cached) throw new Error("Builder session unavailable");
      await drain();
      const head = cached!.session;
      try {
        return remember(
          await request<BuilderSession>(`${path}/${name}`, method, body, {
            "If-Match": `"${head.revision}"`,
            "Idempotency-Key": crypto.randomUUID(),
          }),
        );
      } catch (error) {
        // A conflict returns the canonical head: show it instead of the stale view. A refused
        // Approve (402 insufficient credits, 429 limit) saved its status.error turn: read it.
        // A server or network failure may still have saved its own status.error turn: read it so
        // the transcript shows it with Try again now, not after a reload.
        const status = statusOf(error);
        if ([402, 409, 429].includes(status)) await load();
        else if (status === 0 || status >= 500) await load().catch(() => null);
        throw error;
      }
    });
  }
  return {
    load: () => serialize(load),
    current: () => (cached ? structuredClone(cached.session) : null),
    pendingAnswers: () => ({
      ...structuredClone(cached?.pending?.answers),
      ...structuredClone(cached?.queued),
      ...Object.fromEntries(
        Array.from(detailEdits, ([field, edit]) => [field, edit.value]),
      ),
    }),
    save(answers: Record<string, unknown>, detail?: string) {
      const edit =
        detail === undefined ? undefined : { value: answers[detail] };
      if (detail !== undefined && edit) detailEdits.set(detail, edit);
      const id = enqueue(answers);
      const owned = new Map(Object.keys(answers).map((field) => [field, id]));
      const isLatest = () =>
        detail === undefined || detailEdits.get(detail) === edit;
      return serialize(async () => {
        if (!cached) await load();
        if (!cached) throw new Error("Builder session unavailable");
        if (!isLatest() || id <= drained) return cached.session;
        if (cached.pending && !cached.pending.conflicted) {
          try {
            await flush();
          } catch (error) {
            if (detail === undefined || statusOf(error) !== 409) throw error;
          }
        }
        if (!isLatest()) return cached?.session ?? null;
        try {
          return await writeAnswers(answers, owned);
        } catch (error) {
          if (detail === undefined || statusOf(error) !== 409) throw error;
          return isLatest()
            ? writeAnswers(answers, owned)
            : (cached?.session ?? null);
        }
      }).finally(() => {
        if (detail !== undefined && isLatest()) detailEdits.delete(detail);
      });
    },
    flush: () => serialize(drain),
    /** Server-owned transitions: `confirm-details` records the confirmed brief, `plan` drafts
     * the plan, `create` saves the course and starts the free lesson 1 preview, `stop` ends that
     * job at its next checkpoint and `retry` resumes it. Each flushes pending answers first and
     * sends the revision it last saw. */
    async step(name: BuilderStepName, body: unknown = {}) {
      return transition("POST", name, body);
    },
    /** Free: the learner picks any ready version; the server keeps the choice across reloads. */
    async select(versionId: string) {
      return transition("PUT", "selection", { version_id: versionId });
    },
  };
}

export type BuilderStepName =
  | "confirm-details"
  | "plan"
  | "create"
  | "stop"
  | "retry"
  | "revisions"
  | "approve";

export type BuilderSessionStore = ReturnType<typeof createBuilderSessionStore>;
