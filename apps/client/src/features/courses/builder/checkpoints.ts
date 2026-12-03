import {
  CONFIRMATION,
  clampDays,
  defaults,
  detailsConfirmed,
  guidedDone,
  hasText,
  label,
  type Answers,
} from "./briefState";
import { builderCopy as c, type BuilderCopy } from "./messages";

// Pure view model for the Checkpoints panel. Everything derives from the session
// answers and checkpoint revisions, so sidebar, sheet tab, rail and receipts agree.
export type CheckpointState = "done" | "now" | "todo";
export type ReopenTarget = "guided" | "purpose" | "details";
export type CheckpointRow = {
  id: string;
  label: string;
  value: string;
  state: CheckpointState;
  /** An upstream or own input changed after the learner confirmed it. */
  stale: boolean;
  /** Where the learner goes to change this row; null when it cannot be reopened. */
  reopen: ReopenTarget | null;
};
export type CheckpointGroup = {
  id: string;
  name: string;
  rows: CheckpointRow[];
  stale: boolean;
  /** Present only for completed, editable groups. */
  revisit: ReopenTarget | null;
};
export type Checkpoints = {
  groups: CheckpointGroup[];
  done: number;
  total: number;
  percent: number;
};

const UPSTREAM = ["purpose", "focus_topics"];
// Revision keys each detail row depends on besides its upstream inputs.
const OWN: Record<string, string[]> = {
  duration: ["duration", "days_per_week"],
  lesson_length: ["lesson_length"],
  lesson_styles: ["lesson_styles"],
};

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** Session facts for the plan group: a fresh saved plan completes "Plan approved"; a
 * created course completes "Course created". */
export type PlanFacts = {
  planned: boolean;
  stale: boolean;
  created: boolean;
  summary: string;
  /** A revision exists (a version beyond v1), so lesson 1 was reviewed. */
  reviewed?: boolean;
  /** The approved build finished: every remaining lesson is ready. */
  built?: boolean;
};

export function deriveCheckpoints(
  answers: Answers,
  revisions: Record<string, number>,
  copy: BuilderCopy = c,
  plan?: PlanFacts,
): Checkpoints {
  const confirmation = answers[CONFIRMATION];
  const stamp = new Set(Array.isArray(confirmation) ? confirmation : []);
  const confirmed = detailsConfirmed(answers);
  const changed = (ids: string[]) =>
    confirmed &&
    ids.some((id) => id in revisions && !stamp.has(`${id}:${revisions[id]}`));
  const upstreamChanged = changed(UPSTREAM);

  type Draft = Omit<CheckpointRow, "state"> & { done: boolean };
  const detail = (id: keyof BuilderCopy["rows"], value: string): Draft => {
    const stale = upstreamChanged || changed(OWN[id]);
    return {
      id,
      label: copy.rows[id],
      value: confirmed ? value : copy.notYet,
      done: confirmed && !stale,
      stale,
      reopen: confirmed ? "details" : null,
    };
  };
  const duration = String(answers.duration ?? defaults.duration);
  const days = clampDays(answers.days_per_week ?? defaults.days_per_week);
  const length = String(answers.lesson_length ?? defaults.lesson_length);
  const styles = list(answers.lesson_styles).map((id) => label(id, copy));
  const pending = (id: keyof BuilderCopy["rows"]): Draft => ({
    id,
    label: copy.rows[id],
    value: copy.notYet,
    done: false,
    stale: false,
    reopen: null,
  });
  const purposeSet = hasText(answers.purpose);
  const focus = list(answers.focus_topics);

  const drafts: { id: string; rows: Draft[]; revisit: ReopenTarget | null }[] =
    [
      {
        id: "guided",
        revisit: guidedDone(answers) ? "guided" : null,
        rows: [
          {
            id: "topic",
            label: copy.rows.topic,
            value: hasText(answers.topic) ? String(answers.topic) : copy.notYet,
            done: hasText(answers.topic),
            stale: false,
            reopen: null,
          },
          {
            id: "purpose",
            label: copy.rows.purpose,
            value: purposeSet
              ? label(String(answers.purpose), copy)
              : copy.notYet,
            done: purposeSet,
            stale: false,
            reopen: purposeSet ? "purpose" : null,
          },
          {
            id: "focus_topics",
            label: copy.rows.focus_topics,
            value: focus.length
              ? focus.map((id) => label(id, copy)).join(", ")
              : copy.notYet,
            done: focus.length > 0,
            stale: false,
            reopen: focus.length ? "guided" : null,
          },
        ],
      },
      {
        id: "details",
        revisit: confirmed ? "details" : null,
        rows: [
          detail(
            "duration",
            `${label(duration, copy)} · ${copy.daysPerWeek(days)}`,
          ),
          detail("lesson_length", `${length} ${copy.min}`),
          detail(
            "lesson_styles",
            styles.length ? styles.join(", ") : copy.none,
          ),
        ],
      },
      {
        id: "plan",
        revisit: null,
        rows: [
          plan?.planned && !plan.stale
            ? { ...pending("plan"), value: plan.summary, done: true }
            : pending("plan"),
          plan?.created
            ? { ...pending("created"), value: copy.free, done: true }
            : pending("created"),
        ],
      },
      {
        id: "refine",
        revisit: null,
        rows: [
          plan?.reviewed
            ? { ...pending("reviewed"), value: copy.free, done: true }
            : pending("reviewed"),
          plan?.built
            ? { ...pending("remaining"), value: copy.saved, done: true }
            : pending("remaining"), // Todo until the approved build finishes.
        ],
      },
    ];

  // Every row not done is "now" when it is stale or the first gap; later gaps are "todo".
  let gap = false;
  let done = 0;
  let total = 0;
  const groups = drafts.map((group, index): CheckpointGroup => {
    const rows = group.rows.map(({ done: ok, ...row }): CheckpointRow => {
      total += 1;
      if (ok) {
        done += 1;
        return { ...row, state: "done" };
      }
      const state: CheckpointState = row.stale || !gap ? "now" : "todo";
      gap = true;
      return { ...row, state };
    });
    return {
      id: group.id,
      name: copy.groups[index],
      rows,
      stale: rows.some((r) => r.stale),
      revisit: group.revisit,
    };
  });
  return { groups, done, total, percent: Math.round((done / total) * 100) };
}
