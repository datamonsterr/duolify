import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

// CB17: free planning is bounded. The dev default allows 3 plans per session; the 4th is
// rejected with a limit_exceeded status.error block (no provider call), and the earlier plan
// stays stored and readable.
test("builder_plan_limit", async ({ page }) => {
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
  ) => {
    const response = await page.context().request.fetch(apiBase + path, {
      method,
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        "Idempotency-Key": crypto.randomUUID(),
        ...(revision ? { "If-Match": `"${revision}"` } : {}),
      },
      data: body,
    });
    return { status: response.status(), body: await response.json() };
  };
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
  const id = created.body.session_id;
  let revision = created.body.revision;
  let lastPlanned:
    | {
        turns: {
          blocks: { type: string; payload: Record<string, unknown> }[];
        }[];
        state: string;
        revision: number;
      }
    | undefined;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const saved = await call(
      "PUT",
      `/v1/builder-sessions/${id}`,
      { answers: { ...brief, topic: `Astronomy ${attempt}` } },
      revision,
    );
    expect(saved.status, `save ${attempt}`).toBe(200);
    const confirmed = await call(
      "POST",
      `/v1/builder-sessions/${id}/confirm-details`,
      {},
      saved.body.revision,
    );
    expect(confirmed.status, `confirm ${attempt}`).toBe(200);
    const planned = await call(
      "POST",
      `/v1/builder-sessions/${id}/plan`,
      {},
      confirmed.body.revision,
    );
    expect(planned.status, `plan ${attempt}`).toBe(200);
    revision = planned.body.revision;
    if (attempt < 4) {
      expect(planned.body.state).toBe("plan_ready");
    } else {
      lastPlanned = planned.body;
    }
  }

  expect(lastPlanned?.state).toBe("plan_failed");
  const block = lastPlanned!.turns.at(-1)!.blocks[0];
  expect(block.type).toBe("status.error");
  expect(block.payload.reason_code).toBe("limit_exceeded");
  expect(block.payload).toHaveProperty("retry_after_seconds", null);

  // Earlier plans stay visible in the transcript and the newest stored plan is still readable.
  const planBlocks = lastPlanned!.turns
    .flatMap((t) => t.blocks)
    .filter((b) => b.type === "plan");
  expect(planBlocks).toHaveLength(3);
  const plan = await call("GET", `/v1/builder-sessions/${id}/plan`);
  expect(plan.status).toBe(200);
  expect(plan.body.lesson_count).toBe(14);
  expect(plan.body.brief.topic).toBe("Astronomy 3");
});
