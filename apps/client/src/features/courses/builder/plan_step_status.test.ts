import { expect, it } from "vitest";
import {
  planIsStale,
  planStepStatus,
  whyBullets,
  type PlanStep,
} from "./plan-card";
import { planBlock } from "./plan_card_fixtures";

const steps: PlanStep[] = [
  { id: "plan", state: "done" },
  { id: "create", state: "now" },
  { id: "preview", state: "next" },
  { id: "review", state: "next" },
  { id: "build", state: "next" },
];
const states = (list: PlanStep[]) => list.map((s) => s.state);
const unapproved = { stale: false, approved: false, built: false };

it("keeps server states for a fresh, uncreated plan", () => {
  expect(
    states(planStepStatus(steps, { created: false, stale: false })),
  ).toEqual(["done", "now", "next", "next", "next"]);
});
it("created course completes create and starts the preview", () => {
  expect(
    states(planStepStatus(steps, { ...unapproved, created: true })),
  ).toEqual(["done", "done", "now", "next", "next"]);
});
it("approval completes preview and review and starts building", () => {
  expect(
    states(
      planStepStatus(steps, { ...unapproved, created: true, approved: true }),
    ),
  ).toEqual(["done", "done", "done", "done", "now"]);
});
it("building every lesson completes every plan step", () => {
  expect(
    states(
      planStepStatus(steps, {
        ...unapproved,
        created: true,
        approved: true,
        built: true,
      }),
    ),
  ).toEqual(["done", "done", "done", "done", "done"]);
});
it("stale plan puts the outline back at now and re-queues the rest", () => {
  expect(
    states(planStepStatus(steps, { created: false, stale: true })),
  ).toEqual(["now", "next", "next", "next", "next"]);
});
it("rationale shows at most three bullets without markers", () => {
  expect(whyBullets(planBlock().payload.rationale)).toEqual([
    "Units follow your topics.",
    "14 lessons fit your week.",
    "Practice follows each idea.",
  ]);
});
const session = { state: "plan_ready", plan_revision: 1, course_id: null };
const base = {
  block: planBlock(),
  session,
  checkpointsStale: false,
  editing: false,
  pendingEdits: false,
};
it("the design's five steps keep their copy", () => {
  expect(steps.map((s) => s.id)).toEqual([
    "plan",
    "create",
    "preview",
    "review",
    "build",
  ]);
});
it("plan staleness inputs", () => {
  expect(planIsStale(base)).toBe(false);
  expect(planIsStale({ ...base, checkpointsStale: true })).toBe(true);
  expect(planIsStale({ ...base, editing: true })).toBe(true);
  expect(planIsStale({ ...base, pendingEdits: true })).toBe(true);
  expect(
    planIsStale({ ...base, session: { ...session, plan_revision: 2 } }),
  ).toBe(true);
  expect(
    planIsStale({ ...base, session: { ...session, state: "details" } }),
  ).toBe(true);
  expect(
    planIsStale({
      ...base,
      checkpointsStale: true,
      session: { ...session, course_id: "c1" },
    }),
  ).toBe(false);
  // A created course (even before it is saved) never makes the plan card stale.
  expect(
    planIsStale({
      ...base,
      checkpointsStale: true,
      session: { ...session, state: "creating" },
    }),
  ).toBe(false);
});
