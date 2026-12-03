import type { BuilderAction, BuilderBlock, BuilderTurn } from "./protocol";
import type { BriefDuration, LessonLength, LessonStyle } from "../brief";
import { builderCopy as copy, type BuilderCopy } from "./messages";

// Pure state for the guided questions and details steps. Answers live in the builder
// session (server wins); this module only normalises them and derives what to show.
export type Answers = Record<string, unknown>;
export type Editing = "guided" | "purpose" | "details" | null;

export const purposeIds = ["kids", "fun", "work", "study"] as const;
export const focusIds = [
  "basics",
  "history",
  "everyday",
  "hands",
  "mistakes",
  "latest",
] as const;
export const durationIds: BriefDuration[] = ["2w", "1m", "3m", "ongoing"];
export const lengthIds: LessonLength[] = ["3", "5", "10"];
export const styleIds: LessonStyle[] = ["stories", "quiz", "hands", "visual"];
export const MAX_DAYS = 7;
export const defaults = {
  duration: "1m",
  days_per_week: 4,
  lesson_length: "5",
  lesson_styles: [] as string[],
} as const;
// Inputs a plan depends on. Any change after confirmation makes the confirmation stale.
export const inputIds = [
  "purpose",
  "focus_topics",
  "duration",
  "days_per_week",
  "lesson_length",
  "lesson_styles",
] as const;
export const detailIds = inputIds.slice(2);
export const CONFIRMATION = "details_confirmation";

export function clampDays(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return defaults.days_per_week;
  return Math.min(MAX_DAYS, Math.max(1, Math.round(n)));
}
const known = (ids: readonly string[], value: unknown): string[] => {
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.filter((v): v is string => ids.includes(v)))];
};

/** Normalised answer for one checkpoint. An invalid value leaves the answer untouched. */
export function applyAnswer(
  answers: Answers,
  id: string,
  value: unknown,
): Answers {
  const next = { ...answers };
  switch (id) {
    case "purpose": {
      // Single choice: a list collapses to its first entry.
      const one = Array.isArray(value) ? value[0] : value;
      if (
        typeof one === "string" &&
        (purposeIds as readonly string[]).includes(one)
      )
        next.purpose = one;
      else if (
        typeof one === "object" &&
        one !== null &&
        typeof (one as { other?: unknown }).other === "string" &&
        (one as { other: string }).other.trim()
      )
        next.purpose = `other:${(one as { other: string }).other.trim().slice(0, 200)}`;
      return next;
    }
    case "focus_topics":
      next.focus_topics = known(focusIds, value);
      return next;
    case "lesson_styles":
      next.lesson_styles = known(styleIds, value);
      return next;
    case "days_per_week":
      next.days_per_week = clampDays(value);
      return next;
    case "duration":
      if (durationIds.includes(value as BriefDuration)) next.duration = value;
      return next;
    case "lesson_length":
      if (lengthIds.includes(String(value) as LessonLength))
        next.lesson_length = String(value);
      return next;
    default:
      if (typeof value === "string") next[id] = value.trim().slice(0, 500);
      return next;
  }
}

/** The one place builder answers become the API's v2 Brief answer keys (services/api
 * courses.briefFromDraftAnswers). The UI keeps its own keys (purpose, focus_topics); on Make a
 * plan these are saved alongside them, then confirm-details validates them server side.
 * `character_id` null is explicit plain narration (the guide picker's No character, also what an
 * unchosen guide records); a string is the chosen owned Character. The API pins its version
 * on confirm-details and refuses another Learner's Character. */
export function briefAnswers(a: Answers): Record<string, unknown> {
  const purpose = String(a.purpose ?? "");
  return {
    goal: label(purpose),
    include_topics: known(focusIds, a.focus_topics)
      .map((id) => label(id))
      .join(", "),
    duration: a.duration ?? defaults.duration,
    days_per_week: clampDays(a.days_per_week ?? defaults.days_per_week),
    lesson_length: String(a.lesson_length ?? defaults.lesson_length),
    lesson_styles: known(styleIds, a.lesson_styles),
    character_id: typeof a.character_id === "string" ? a.character_id : null,
  };
}

export const confirmationStamp = (revisions: Record<string, number>) =>
  inputIds
    .filter((id) => id in revisions)
    .map((id) => `${id}:${revisions[id]}`);
/** Stale when any input changed since the learner confirmed. No confirmation, nothing to recheck. */
export function isConfirmationStale(
  confirmation: unknown,
  revisions: Record<string, number>,
): boolean {
  if (!Array.isArray(confirmation)) return false;
  const stamp = new Set(confirmation);
  return inputIds.some(
    (id) => id in revisions && !stamp.has(`${id}:${revisions[id]}`),
  );
}

export const hasText = (v: unknown) => typeof v === "string" && v !== "";
export const guidedDone = (a: Answers) =>
  hasText(a.purpose) &&
  Array.isArray(a.focus_topics) &&
  a.focus_topics.length > 0;
export const detailsConfirmed = (a: Answers) => Array.isArray(a[CONFIRMATION]);

export type BuilderStage = "topic" | "guided" | "details" | "plan";
export function stageOf(a: Answers, editing: Editing): BuilderStage {
  if (!hasText(a.topic)) return "topic";
  if (!guidedDone(a) || editing === "guided" || editing === "purpose")
    return "guided";
  if (!detailsConfirmed(a) || editing === "details") return "details";
  return "plan";
}

export const label = (id: string, c: BuilderCopy = copy) =>
  id.startsWith("other:") ? id.slice(6) : (c.labels[id] ?? id);
export const purposeSummary = (a: Answers, c: BuilderCopy = copy) =>
  `${c.purpose}: ${label(String(a.purpose ?? ""), c)}`;
export const focusSummary = (a: Answers, c: BuilderCopy = copy) =>
  `${c.focus}: ${known(focusIds, a.focus_topics)
    .map((id) => label(id, c))
    .join(", ")}`;
export function detailsSummary(a: Answers, c: BuilderCopy = copy) {
  const duration = String(a.duration ?? defaults.duration);
  const days = clampDays(a.days_per_week ?? defaults.days_per_week);
  const length = String(a.lesson_length ?? defaults.lesson_length);
  return [
    `${label(duration, c)} · ${c.daysPerWeek(days)}`,
    `${length} ${c.min} ${c.lessonsWord}`,
  ];
}

// Local turns use a fixed revision so block state survives each save. Saves themselves
// always go through the session store, which sends the real revision.
const LOCAL_REVISION = 0;
type Spec = {
  type: BuilderBlock["type"];
  payload: unknown;
  action?: BuilderAction["kind"];
  target: string;
};
/** Wrap one block in a validated-shape turn so BlockRenderer owns all rendering and fail-closed checks. */
export function localTurn(
  sessionId: string,
  id: string,
  spec: Spec,
): BuilderTurn {
  const actions = spec.action
    ? [
        {
          action_id: `a-${id}-${spec.action}`,
          kind: spec.action,
          expected_session_revision: LOCAL_REVISION,
          target_ids: [spec.target],
        },
      ]
    : [];
  return {
    schema_version: 1,
    session_id: sessionId,
    session_revision: LOCAL_REVISION,
    turn_id: `t-${id}`,
    blocks: [
      {
        block_id: `b-${id}`,
        type: spec.type,
        payload_version: 1,
        payload: spec.payload,
        actions,
      } as BuilderBlock,
    ],
  };
}
