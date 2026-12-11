import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";
import { estimateLessons } from "../src/features/courses/builder/estimate";

// CB05: the displayed estimate (shared policy) and the generated outline agree for every
// boundary schedule. The mock Engine plans through the real API endpoints, including the
// production confirm-details edge.
test("builder_plan_matches_schedule", async ({ page }) => {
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
  const brief = (duration: string, days: number) => ({
    topic: "Astronomy",
    goal: "Read the night sky",
    include_topics: "Planets, Moon phases, Stars",
    skip_topics: "Astrology",
    level: "beginner",
    maths: "light",
    viewing_conditions: "balcony",
    lesson_length: "5",
    language: "English",
    duration,
    days_per_week: days,
    character_id: null,
    lesson_styles: ["stories"],
  });

  for (const [duration, days] of [
    ["2w", 1],
    ["1m", 4],
    ["ongoing", 7],
    ["3m", 7],
  ] as const) {
    const shown = estimateLessons(duration, days);
    const created = await call("POST", "/v1/builder-sessions", {});
    expect(created.status).toBe(201);
    const id = created.body.session_id;
    const saved = await call(
      "PUT",
      `/v1/builder-sessions/${id}`,
      { answers: brief(duration, days) },
      created.body.revision,
    );
    expect(saved.status).toBe(200);
    const confirmed = await call(
      "POST",
      `/v1/builder-sessions/${id}/confirm-details`,
      {},
      saved.body.revision,
    );
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.state).toBe("details");

    const planned = await call(
      "POST",
      `/v1/builder-sessions/${id}/plan`,
      {},
      confirmed.body.revision,
    );
    expect(planned.status, `${duration}/${days}`).toBe(200);
    expect(planned.body.state).toBe("plan_ready");
    const block = planned.body.turns.at(-1).blocks[0];
    expect(block.type).toBe("plan");
    expect(block.payload.lesson_count).toBe(shown);
    expect(block.actions.map((a: { kind: string }) => a.kind)).toEqual([
      "create_course",
      "change_details",
    ]);

    const plan = await call("GET", `/v1/builder-sessions/${id}/plan`);
    expect(plan.status).toBe(200);
    const lessons = plan.body.units.flatMap(
      (u: { lessons: unknown[] }) => u.lessons,
    );
    expect(lessons).toHaveLength(shown as number);
    expect(plan.body.lesson_count).toBe(shown);
    expect(plan.body.units.length).toBeLessThanOrEqual(10);
    expect(plan.body.rationale.length).toBeGreaterThanOrEqual(1);
    expect(plan.body.rationale.length).toBeLessThanOrEqual(3);
    const titles = plan.body.units.map((u: { title: string }) => u.title);
    for (const focus of ["Planets", "Moon phases", "Stars"])
      expect(titles).toContain(focus);
    expect(
      JSON.stringify([plan.body.units, plan.body.rationale]).toLowerCase(),
    ).not.toContain("astrology");
  }
});
