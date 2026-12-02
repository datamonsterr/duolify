import type { BuilderSession } from "./api";
import type { PlanBlock } from "./plan-card";

export const planBlock = (
  over: Partial<PlanBlock["payload"]> = {},
  kinds: ("create_course" | "change_details")[] = [
    "create_course",
    "change_details",
  ],
): PlanBlock => ({
  block_id: "block-plan-1",
  type: "plan",
  payload_version: 1,
  payload: {
    plan_revision: 1,
    brief_revision: 1,
    outline_ref: "outlines/plan-1",
    unit_count: 3,
    lesson_count: 14,
    steps: [
      { id: "plan", state: "done" },
      { id: "create", state: "now" },
      { id: "preview", state: "next" },
      { id: "review", state: "next" },
      { id: "build", state: "next" },
    ],
    rationale:
      "- Units follow your topics.\n- 14 lessons fit your week.\n- Practice follows each idea.\n- Fourth bullet is cut.",
    ...over,
  },
  actions: kinds.map((kind) => ({
    action_id: `action-${kind}`,
    kind,
    expected_session_revision: 7,
    target_ids: kind === "create_course" ? ["plan-1"] : [],
  })),
});

export const planTurn = (block: PlanBlock = planBlock()) => ({
  schema_version: 1,
  session_id: "s1",
  session_revision: 7,
  turn_id: "turn-plan-1",
  blocks: [block],
});

export const outline = {
  plan_id: "plan-1",
  plan_revision: 1,
  unit_count: 2,
  lesson_count: 3,
  units: [
    {
      id: "u1",
      title: "Seeing the sky",
      lessons: [
        { id: "l1", title: "Stars" },
        { id: "l2", title: "Moon" },
      ],
    },
    { id: "u2", title: "Planets", lessons: [{ id: "l3", title: "Mars" }] },
  ],
};

const stamp = [
  "days_per_week:1",
  "duration:1",
  "focus_topics:1",
  "lesson_length:1",
  "lesson_styles:1",
  "purpose:1",
];
export function plannedSession(): BuilderSession {
  return {
    schema_version: 1,
    session_id: "s1",
    revision: 7,
    state: "plan_ready",
    stage: 3,
    answers: {
      topic: "Astronomy",
      purpose: "kids",
      focus_topics: ["basics", "history"],
      duration: "3m",
      days_per_week: 5,
      lesson_length: "10",
      lesson_styles: ["quiz"],
      details_confirmation: stamp,
    },
    checkpoint_revisions: Object.fromEntries(
      [
        "topic",
        "purpose",
        "focus_topics",
        "duration",
        "days_per_week",
        "lesson_length",
        "lesson_styles",
      ].map((k) => [k, 1]),
    ),
    turns: [planTurn() as never],
    plan_revision: 1,
    plan_id: "plan-1",
    job_id: null,
    course_id: null,
    selected_preview_version_id: null,
    expires_at: "2099-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}
