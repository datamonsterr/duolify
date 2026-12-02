import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

type Block = {
  type: string;
  payload: Record<string, unknown>;
  actions: { action_id: string; kind: string; target_ids: string[] }[];
};
type Session = {
  session_id: string;
  revision: number;
  state: string;
  plan_id: string | null;
  plan_revision: number;
  head_preview_version_id: string | null;
  selected_preview_version_id: string | null;
  turns: { blocks: Block[] }[];
};

// CB13: a revision appends an immutable version. Create the first preview, revise it with chips
// and text, and see a preview.diff and preview.lesson for v2 while v1 still plays unchanged. A
// stale base conflicts, any version stays selectable and the credit balance never moves.
test("builder_revision_preserves_previous_versions", async ({ page }) => {
  await page.goto("/courses");
  const tokens = await page.evaluate(() =>
    JSON.parse(
      sessionStorage.getItem("duolify.native-store-fixture") ?? "null",
    ),
  );
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    revision?: number,
    key: string = crypto.randomUUID(),
  ) => {
    const response = await page.context().request.fetch(apiBase + path, {
      method,
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        "Idempotency-Key": key,
        ...(revision ? { "If-Match": `"${revision}"` } : {}),
      },
      data: body,
    });
    const text = await response.text();
    return {
      status: response.status(),
      text,
      body: text ? (JSON.parse(text) as unknown) : null,
    };
  };
  const wallet = async () =>
    (await call("GET", "/v1/credits/wallet")).body as {
      daily_free: { available: number };
      reserved: number;
    };
  const before = await wallet();

  const brief = {
    topic: "Astronomy",
    goal: "Read the night sky",
    include_topics: "Planets, Moon phases, Stars",
    skip_topics: "Astrology",
    level: "beginner",
    maths: "light",
    viewing_conditions: "balcony",
    lesson_length: "5",
    language: "English",
    duration: "1m",
    days_per_week: 4,
    character_id: null,
    lesson_styles: ["stories"],
  };
  const created = await call("POST", "/v1/builder-sessions", {});
  expect(created.status).toBe(201);
  const id = (created.body as Session).session_id;
  const saved = await call(
    "PUT",
    `/v1/builder-sessions/${id}`,
    { answers: brief },
    (created.body as Session).revision,
  );
  const confirmed = await call(
    "POST",
    `/v1/builder-sessions/${id}/confirm-details`,
    {},
    (saved.body as Session).revision,
  );
  const planned = await call(
    "POST",
    `/v1/builder-sessions/${id}/plan`,
    {},
    (confirmed.body as Session).revision,
  );
  const plan = planned.body as Session;
  expect(plan.state).toBe("plan_ready");
  const createAction = plan.turns
    .at(-1)!
    .blocks.flatMap((b) => b.actions)
    .find((a) => a.kind === "create_course")!;
  const started = await call(
    "POST",
    `/v1/builder-sessions/${id}/create`,
    {
      action_id: createAction.action_id,
      plan_id: plan.plan_id,
      plan_revision: plan.plan_revision,
    },
    plan.revision,
  );
  expect(started.status).toBe(200);

  const until = async (check: (s: Session) => boolean, label: string) => {
    let latest: Session | undefined;
    await expect
      .poll(
        async () => {
          latest = (await call("GET", `/v1/builder-sessions/${id}`))
            .body as Session;
          return check(latest);
        },
        { message: label, timeout: 30_000 },
      )
      .toBe(true);
    return latest!;
  };
  const v1Ready = await until(
    (s) => s.state === "preview_ready" && s.head_preview_version_id !== null,
    "v1 ready",
  );
  const v1 = v1Ready.head_preview_version_id!;
  const v1Before = (
    await call("GET", `/v1/builder-sessions/${id}/previews/${v1}`)
  ).text;
  expect(v1Before).toContain("Eclipses");

  // Revise with two chips and text: progress first, then the diff and the new version.
  const reviseAction = v1Ready.turns
    .at(-1)!
    .blocks.flatMap((b) => b.actions)
    .find((a) => a.kind === "request_revision")!;
  expect(reviseAction.target_ids).toEqual([v1]);
  const feedback = { chips: ["short", "ex"], text: "Keep it friendly." };
  const body = {
    action_id: reviseAction.action_id,
    base_version_id: v1,
    feedback,
  };
  const revisionKey = crypto.randomUUID();
  const revising = await call(
    "POST",
    `/v1/builder-sessions/${id}/revisions`,
    body,
    v1Ready.revision,
    revisionKey,
  );
  expect(revising.status).toBe(200);
  const progress = (revising.body as Session).turns.at(-1)!.blocks[0];
  expect(progress.type).toBe("progress.live");
  expect((revising.body as Session).state).toBe("revising");
  // The same request delivered twice is one revision.
  const replay = await call(
    "POST",
    `/v1/builder-sessions/${id}/revisions`,
    body,
    v1Ready.revision,
    revisionKey,
  );
  expect(replay.status).toBe(200);
  expect((replay.body as Session).revision).toBe(
    (revising.body as Session).revision,
  );

  const v2Ready = await until(
    (s) => s.state === "preview_ready" && s.head_preview_version_id !== v1,
    "v2 ready",
  );
  const v2 = v2Ready.head_preview_version_id!;
  const turn = v2Ready.turns.at(-1)!;
  expect(turn.blocks.map((b) => b.type)).toEqual([
    "preview.diff",
    "preview.lesson",
  ]);
  const diff = turn.blocks[0].payload as {
    base_version_id: string;
    version_id: string;
    changes: { kind: string; summary: string }[];
  };
  expect(diff.base_version_id).toBe(v1);
  expect(diff.version_id).toBe(v2);
  expect(diff.changes.map((c) => c.kind)).toEqual(
    expect.arrayContaining(["changed", "added"]),
  );
  expect(turn.blocks[1].payload.version_number).toBe(2);
  expect(v2Ready.selected_preview_version_id).toBe(v2);

  // v1 is unchanged and plays; v2 carries the revision; tests and retry pools never leave the server.
  const v1After = await call(
    "GET",
    `/v1/builder-sessions/${id}/previews/${v1}`,
  );
  expect(v1After.text).toBe(v1Before);
  const v2Read = await call("GET", `/v1/builder-sessions/${id}/previews/${v2}`);
  expect(v2Read.text).toContain("Example");
  expect(v2Read.text).not.toContain("answer_index");

  // A revision from the old base conflicts and starts nothing.
  const stale = await call(
    "POST",
    `/v1/builder-sessions/${id}/revisions`,
    body,
    v2Ready.revision,
  );
  expect(stale.status).toBe(409);
  expect((stale.body as Session).head_preview_version_id).toBe(v2);

  // The Learner can go back to v1; the head stays v2.
  const picked = await call(
    "PUT",
    `/v1/builder-sessions/${id}/selection`,
    { version_id: v1 },
    v2Ready.revision,
  );
  expect(picked.status).toBe(200);
  expect((picked.body as Session).selected_preview_version_id).toBe(v1);
  expect((picked.body as Session).head_preview_version_id).toBe(v2);
  const list = (await call("GET", `/v1/builder-sessions/${id}/previews`))
    .body as { versions: { version_number: number }[] };
  expect(list.versions.map((v) => v.version_number)).toEqual([1, 2]);

  // Revisions are free.
  const after = await wallet();
  expect(after.daily_free.available).toBe(before.daily_free.available);
  expect(after.reserved).toBe(0);
});
