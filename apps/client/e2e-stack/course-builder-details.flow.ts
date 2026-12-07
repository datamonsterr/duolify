// Regressions for #528 (pace and style lost on a reload during queued saves) and #529 (the
// three-month daily plan returned unavailable) through the real client, API, engine and stack.
import type { Page, Route } from "@playwright/test";
import { session, startRun, ledger, type Run } from "./course-builder";
import { sql } from "./stack-ops";
import { expect, live, localStack, test as base } from "./stack";

const test = base;
test.use({ flowId: "CB20" });

const goal = "Learn the night sky for stargazing with a small telescope";

async function guided(page: Page) {
  await page.getByLabel("Message").fill(goal);
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "Continue · 1 picked" }).click();
}

async function setPace(page: Page, pace: number) {
  const days = page.getByLabel("Days a week");
  const initial = Number(await days.innerText());
  const button = page.getByRole("button", {
    name: pace > initial ? "More days" : "Fewer days",
  });
  for (let i = 0; i < Math.abs(pace - initial); i += 1)
    await button.click({ force: true });
  await expect(days).toHaveText(String(pace));
}

/** The saved plan's brief and its ordered, complete slots (local stack database). */
async function savedPlan(planId: string) {
  const [row] = await sql(
    `SELECT json_build_object('brief',brief,'units',units,'count',lesson_count) FROM builder_plans WHERE id='${planId}'`,
  );
  const { brief, units, count } = JSON.parse(row);
  const ids: string[] = [];
  const bad: string[] = [];
  for (const unit of units) {
    if (!unit.title?.trim() || !unit.lessons?.length)
      bad.push(`unit ${unit.id}`);
    for (const slot of unit.lessons ?? []) {
      if (!slot.title?.trim() || !slot.goal?.trim() || ids.includes(slot.id))
        bad.push(`slot ${slot.id}`);
      ids.push(slot.id);
    }
  }
  const ordered = ids.every((id, i) => id === `l${i + 1}`);
  return { brief, count: Number(count), ids, bad, ordered };
}

async function makePlan(run: Run, budgetSeconds: number) {
  const { page } = run;
  const started = performance.now();
  await page.getByRole("button", { name: "Make a plan" }).click();
  await expect(page.getByText(/\d+ units? · \d+ lessons?/)).toBeVisible({
    timeout: budgetSeconds * 1000 + 15_000,
  });
  const seconds = (performance.now() - started) / 1000;
  const state = await session(run);
  expect(state.state).toBe("plan_ready");
  return { seconds, plan: await savedPlan(state.plan_id!) };
}

test("builder_rapid_details_reload", async ({ page, request }, info) => {
  test.skip(live, "mock mode: the held save makes the race deterministic");
  test.skip(!localStack, "reads the saved plan from the local stack database");
  test.setTimeout(180_000);
  const run = await startRun(page, request, info, "desktop");
  await guided(page);
  await page.getByRole("button", { name: "2 weeks", exact: true }).click();

  // Hold the 3 min save open so the pace and style edits queue behind it, then reload: the
  // held request never reaches the server, as when a browser drops it on navigation.
  let held: Route | undefined;
  const pattern = /\/v1\/builder-sessions\/[0-9a-f-]{36}$/;
  await page.route(pattern, async (route) => {
    const body = route.request().postData() ?? "";
    if (
      !held &&
      route.request().method() === "PUT" &&
      body.includes("lesson_length")
    ) {
      held = route;
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: "3 min", exact: true }).click();
  await expect.poll(() => held !== undefined).toBe(true);
  await setPace(page, 1);
  await page.getByRole("button", { name: "Quick quizzes" }).click();
  await page.getByRole("button", { name: "Continue · 1 picked" }).click();
  await expect(page.getByRole("button", { name: "Make a plan" })).toBeVisible();
  // Unrouting would release the held request, so the route stays until the reload has run.
  await page.reload();
  await held?.abort().catch(() => {});
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await expect(page.getByRole("button", { name: "Make a plan" })).toBeVisible();
  await expect(page.getByLabel("Days a week")).toHaveText("1");

  const restored = await session(run);
  expect(restored.answers.days_per_week, "last pace").toBe(1);
  expect(restored.answers.lesson_styles, "Quick quizzes").toEqual(["quiz"]);
  expect(restored.answers.lesson_length).toBe("3");

  const { plan } = await makePlan(run, 60);
  expect(Number(plan.brief.days_per_week)).toBe(1);
  expect(plan.brief.lesson_styles).toEqual(["quiz"]);
  expect(plan.count).toBe(6);
  expect(plan.ids).toHaveLength(6);
  expect(plan.bad).toEqual([]);
});

test("builder_daily_plan_76", async ({ page, request }, info) => {
  test.skip(!localStack, "reads the saved plan from the local stack database");
  test.setTimeout(300_000);
  const run = await startRun(page, request, info, "desktop");
  const before = await ledger(run);
  await guided(page);
  await page.getByRole("button", { name: "3 months", exact: true }).click();
  await page.getByRole("button", { name: "3 min", exact: true }).click();
  await setPace(page, 7);
  await page.getByRole("button", { name: "Continue · 0 picked" }).click();
  await expect(page.getByRole("button", { name: "Make a plan" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Make a plan" })).toBeVisible();
  const saved = await session(run);
  expect(saved.answers.days_per_week).toBe(7);
  expect(saved.answers.lesson_styles ?? []).toEqual([]);

  const { seconds, plan } = await makePlan(run, 60);
  console.log(`daily plan: ${plan.count} slots in ${seconds.toFixed(3)} s`);
  expect(Number(plan.brief.days_per_week)).toBe(7);
  expect(plan.brief.duration).toBe("3m");
  expect(plan.brief.lesson_styles ?? []).toEqual([]);
  expect(plan.count).toBe(76);
  expect(plan.ids).toHaveLength(76);
  expect(plan.ordered, "slots l1..l76 in order").toBe(true);
  expect(plan.bad).toEqual([]);
  expect(await ledger(run), "planning is free").toEqual(before);
  if (live)
    expect(seconds, "Make a plan to rendered plan").toBeLessThanOrEqual(60);
});
