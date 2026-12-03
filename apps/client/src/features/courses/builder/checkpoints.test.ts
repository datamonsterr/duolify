import { describe, expect, it } from "vitest";
import { CONFIRMATION, confirmationStamp, type Answers } from "./briefState";
import { deriveCheckpoints } from "./checkpoints";

const revisions = {
  topic: 1,
  purpose: 1,
  focus_topics: 1,
  duration: 1,
  days_per_week: 1,
  lesson_length: 1,
  lesson_styles: 1,
};
const guided: Answers = {
  topic: "Astronomy",
  purpose: "fun",
  focus_topics: ["basics"],
};
const confirmed = (revs: Record<string, number> = revisions): Answers => ({
  ...guided,
  duration: "3m",
  days_per_week: 5,
  lesson_length: "10",
  lesson_styles: [],
  [CONFIRMATION]: confirmationStamp(revs),
});
const row = (answers: Answers, revs: Record<string, number>, id: string) =>
  deriveCheckpoints(answers, revs)
    .groups.flatMap((g) => g.rows)
    .find((r) => r.id === id)!;

describe("checkpoints", () => {
  it("checkpoint_completion counts only answered rows and has 4 groups", () => {
    const empty = deriveCheckpoints({}, {});
    expect(empty.groups.map((g) => g.name)).toEqual([
      "1 · Guided questions",
      "2 · Details",
      "3 · Plan & create",
      "4 · Preview & refine",
    ]);
    expect([empty.done, empty.total, empty.percent]).toEqual([0, 10, 0]);
    expect(empty.groups[0].rows[0].state).toBe("now");
    const half = deriveCheckpoints(guided, revisions);
    expect(half.done).toBe(3);
    expect(half.percent).toBe(30);
    expect(half.groups[1].rows.map((r) => r.state)).toEqual([
      "now",
      "todo",
      "todo",
    ]);
    // Unconfirmed detail defaults never read as done.
    const defaults = deriveCheckpoints(
      { ...guided, duration: "1m" },
      revisions,
    );
    expect(defaults.groups[1].rows[0]).toMatchObject({
      state: "now",
      value: "Not yet",
    });
    const all = deriveCheckpoints(confirmed(), revisions);
    expect(all.done).toBe(6);
    expect(all.groups[1].rows[2].value).toBe("None");
    // Plan and preview rows have no session state yet: never done.
    expect(all.groups[2].rows.every((r) => r.state !== "done")).toBe(true);
    expect(all.groups[2].rows[0].state).toBe("now");
  });

  it("revisit targets only editable past groups", () => {
    expect(deriveCheckpoints({}, {}).groups.map((g) => g.revisit)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(
      deriveCheckpoints(guided, revisions).groups.map((g) => g.revisit),
    ).toEqual(["guided", null, null, null]);
    expect(
      deriveCheckpoints(confirmed(), revisions).groups.map((g) => g.revisit),
    ).toEqual(["guided", "details", null, null]);
  });

  it("upstream_edit_marks_dependants_stale", () => {
    const answers = confirmed();
    const edited = { ...revisions, purpose: 2 };
    const out = deriveCheckpoints(answers, edited);
    expect(row(answers, edited, "purpose")).toMatchObject({
      state: "done",
      stale: false,
    });
    for (const id of ["duration", "lesson_length", "lesson_styles"])
      expect(row(answers, edited, id)).toMatchObject({
        state: "now",
        stale: true,
      });
    // Stale rows keep their value but stop counting as complete.
    expect(row(answers, edited, "duration").value).toBe(
      "3 months · 5 days/week",
    );
    expect(out.done).toBe(3);
    expect(out.groups[1].stale).toBe(true);
    expect(out.groups[1].revisit).toBe("details");
    // A detail edit marks that detail stale too.
    const own = { ...revisions, duration: 2 };
    expect(row(answers, own, "duration").stale).toBe(true);
    expect(row(answers, own, "purpose").stale).toBe(false);
    // Re-confirming clears it.
    const again = confirmed(edited);
    expect(deriveCheckpoints(again, edited).done).toBe(6);
  });
});

describe("remaining lessons", () => {
  const facts = { planned: true, stale: false, created: true, summary: "x" };
  const remaining = (built: boolean) =>
    deriveCheckpoints(confirmed(), revisions, undefined, { ...facts, built })
      .groups.flatMap((g) => g.rows)
      .find((r) => r.id === "remaining")!;
  it("stays todo until the approved build finishes, then completes", () => {
    expect(remaining(false).state).not.toBe("done");
    expect(remaining(true)).toMatchObject({ state: "done", stale: false });
  });
});
