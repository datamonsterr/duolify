import { describe, expect, it } from "vitest";
import {
  applyAnswer,
  briefAnswers,
  clampDays,
  confirmationStamp,
  isConfirmationStale,
} from "./briefState";

describe("builder brief state", () => {
  it("purpose_is_single", () => {
    let a = applyAnswer({}, "purpose", "fun");
    a = applyAnswer(a, "purpose", "study");
    expect(a.purpose).toBe("study");
    expect(applyAnswer({}, "purpose", ["fun", "work"]).purpose).toBe("fun");
    expect(applyAnswer({}, "purpose", { other: " for owls " }).purpose).toBe(
      "other:for owls",
    );
    expect(applyAnswer({}, "purpose", "bogus").purpose).toBeUndefined();
  });

  it("focus_is_multi", () => {
    const a = applyAnswer({}, "focus_topics", ["basics", "history", "basics"]);
    expect(a.focus_topics).toEqual(["basics", "history"]);
    expect(applyAnswer(a, "focus_topics", ["nope"]).focus_topics).toEqual([]);
    expect(applyAnswer({}, "lesson_styles", ["quiz", "visual"])).toEqual({
      lesson_styles: ["quiz", "visual"],
    });
  });

  it("days_clamp_1_to_7", () => {
    expect(clampDays(0)).toBe(1);
    expect(clampDays(-3)).toBe(1);
    expect(clampDays(8)).toBe(7);
    expect(clampDays(3.6)).toBe(4);
    expect(clampDays(Number.NaN)).toBe(4);
    expect(applyAnswer({}, "days_per_week", 12).days_per_week).toBe(7);
  });

  it("brief_answers_use_api_brief_keys", () => {
    const brief = briefAnswers({
      purpose: "fun",
      focus_topics: ["basics", "history"],
      duration: "3m",
      days_per_week: 9,
      lesson_length: "10",
      lesson_styles: ["quiz"],
      topic: "Astronomy",
    });
    expect(brief).toEqual({
      goal: "Just for fun",
      include_topics: "The basics, History",
      duration: "3m",
      days_per_week: 7,
      lesson_length: "10",
      lesson_styles: ["quiz"],
      character_id: null,
    });
    const defaulted = briefAnswers({
      purpose: "other:for owls",
      focus_topics: [],
    });
    expect(defaulted).toMatchObject({
      goal: "for owls",
      duration: "1m",
      days_per_week: 4,
      lesson_length: "5",
      lesson_styles: [],
    });
    expect(briefAnswers({ character_id: "c-1" }).character_id).toBe("c-1");
  });

  it("explicit_none_uses_plain_narration", () => {
    // Explicit none and an unchosen guide both send null (plain narration), never a Character.
    expect(briefAnswers({ character_id: null }).character_id).toBeNull();
    expect(briefAnswers({}).character_id).toBeNull();
    expect(briefAnswers({ character_id: 5 }).character_id).toBeNull();
    expect(briefAnswers({ character_id: "c-1" }).character_id).toBe("c-1");
  });

  it("edit_invalidates_dependent_confirmation", () => {
    const revisions = { purpose: 1, focus_topics: 1, duration: 1 };
    const stamp = confirmationStamp(revisions);
    expect(isConfirmationStale(stamp, revisions)).toBe(false);
    expect(isConfirmationStale(stamp, { ...revisions, purpose: 2 })).toBe(true);
    expect(isConfirmationStale(undefined, revisions)).toBe(false);
    // Later answers stay available after an upstream edit.
    const answers = applyAnswer({ duration: "3m" }, "purpose", "work");
    expect(answers.duration).toBe("3m");
  });
});
