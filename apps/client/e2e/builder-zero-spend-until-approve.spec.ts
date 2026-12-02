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
  stage: number;
  plan_id: string | null;
  plan_revision: number;
  approved_at: string | null;
  head_preview_version_id: string | null;
  selected_preview_version_id: string | null;
  turns: { blocks: Block[] }[];
};
type Wallet = {
  daily_free: { available: number };
  purchased: number;
  reserved: number;
};

// CB15: the builder is free until Approve. Create, revise and playback leave the balance and
// ledger untouched; Approve without funds charges nothing and starts no build; with funds it holds
// exactly the configured creation price once, for the explicitly selected (older) version, and a
// duplicate approval cannot hold a second time. No test code carries the price: it is read from
// the pricing config.
test("builder_zero_spend_until_approve", async ({ page }) => {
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
    (await call("GET", "/v1/credits/wallet")).body as Wallet;
  const pricing = (await call("GET", "/v1/pricing")).body as {
    actions: Record<string, { credits: number }>;
  };
  const price = pricing.actions.outline.credits;
  expect(price).toBeGreaterThan(0);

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
  expect(
    (
      await call(
        "POST",
        `/v1/builder-sessions/${id}/create`,
        {
          action_id: createAction.action_id,
          plan_id: plan.plan_id,
          plan_revision: plan.plan_revision,
        },
        plan.revision,
      )
    ).status,
  ).toBe(200);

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
  // Playback of a version is free too.
  expect(
    (await call("GET", `/v1/builder-sessions/${id}/previews/${v1}`)).status,
  ).toBe(200);

  // Create + revise: balance and reservations unchanged.
  const reviseAction = v1Ready.turns
    .at(-1)!
    .blocks.flatMap((b) => b.actions)
    .find((a) => a.kind === "request_revision")!;
  expect(
    (
      await call(
        "POST",
        `/v1/builder-sessions/${id}/revisions`,
        {
          action_id: reviseAction.action_id,
          base_version_id: v1,
          feedback: { chips: ["short"], text: "" },
        },
        v1Ready.revision,
      )
    ).status,
  ).toBe(200);
  const v2Ready = await until(
    (s) => s.state === "preview_ready" && s.head_preview_version_id !== v1,
    "v2 ready",
  );
  const afterFree = await wallet();
  expect(afterFree).toMatchObject({
    purchased: before.purchased,
    reserved: 0,
    daily_free: { available: before.daily_free.available },
  });

  // Approve without funds: refused, nothing reserved, no build, still preview_ready.
  const approveBody = (action: string, version: string) => ({
    action_id: action,
    plan_id: v2Ready.plan_id,
    version_id: version,
  });
  const poor = await call(
    "POST",
    `/v1/builder-sessions/${id}/approve`,
    approveBody("action-approve-poor", v1),
    v2Ready.revision,
  );
  expect(poor.status).toBe(402);
  const refused = poor.body as Session;
  expect(refused.state).toBe("preview_ready");
  expect(refused.approved_at).toBeNull();
  expect(refused.turns.at(-1)!.blocks[0]).toMatchObject({
    type: "status.error",
    payload: { reason_code: "insufficient_credits" },
  });
  expect(await wallet()).toMatchObject({
    purchased: before.purchased,
    reserved: 0,
  });

  // Fund, then approve the OLDER version v1 (v2 is the head). A stale revision conflicts first.
  const fund = await call("POST", "/test/builder/fund", { credits: price * 3 });
  expect(fund.status).toBe(204);
  const funded = await wallet();
  // The build (CB16) may already have settled by the time we look: the available balance drops by the
  // hold, then by the settled charge, so the drop is the one approved charge, never above the price.
  const committed = async () => {
    const w = await wallet();
    return funded.purchased - w.purchased;
  };
  const stale = await call(
    "POST",
    `/v1/builder-sessions/${id}/approve`,
    approveBody("action-approve-stale", v1),
    v2Ready.revision,
  );
  expect(stale.status).toBe(409);
  expect(await wallet()).toMatchObject({ reserved: 0 });

  const key = crypto.randomUUID();
  const approved = await call(
    "POST",
    `/v1/builder-sessions/${id}/approve`,
    approveBody("action-approve-1", v1),
    refused.revision,
    key,
  );
  expect(approved.status).toBe(200);
  const after = approved.body as Session;
  expect(after.state).toBe("building");
  expect(after.stage).toBe(4);
  expect(after.approved_at).not.toBeNull();
  expect(after.selected_preview_version_id).toBe(v1);
  expect(after.head_preview_version_id).toBe(v2Ready.head_preview_version_id);
  expect(after.turns.at(-1)!.blocks[0]).toMatchObject({
    type: "confirm.credits",
    payload: { max_credits: price, preview_version_id: v1 },
  });

  // Exactly one reservation of the configured price; a replay and a second approval add none.
  expect(await committed()).toBeGreaterThan(0);
  expect(await committed()).toBeLessThanOrEqual(price);
  const replay = await call(
    "POST",
    `/v1/builder-sessions/${id}/approve`,
    approveBody("action-approve-1", v1),
    refused.revision,
    key,
  );
  expect(replay.status).toBe(200);
  expect((replay.body as Session).revision).toBe(after.revision);
  const duplicate = await call(
    "POST",
    `/v1/builder-sessions/${id}/approve`,
    approveBody("action-approve-2", v1),
    after.revision,
  );
  expect(duplicate.status).toBe(409);
  expect((duplicate.body as Session).state).toBe("building");
  expect(await committed()).toBeLessThanOrEqual(price);
});
