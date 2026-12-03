import { describe, expect, it } from "vitest";
import { emptyBrief, type BuilderBrief } from "../courses/brief";
import { answersToBrief, briefToDraft } from "./briefMapping";

describe("legacy brief mapping with builder preferences", () => {
  const brief: BuilderBrief = {
    ...emptyBrief(),
    brief_schema_version: 2,
    topic: "Astronomy",
    duration: "1m",
    days_per_week: 4,
    lesson_length: "5",
    character_id: null,
    lesson_styles: ["quiz", "visual"],
  };

  it("maps only the legacy question fields into guided answers", () => {
    const draft = briefToDraft(brief);
    expect(draft.answers.topic).toEqual({ value: "Astronomy" });
    for (const key of [
      "brief_schema_version",
      "duration",
      "days_per_week",
      "character_id",
      "lesson_styles",
    ]) {
      expect(draft.answers[key]).toBeUndefined();
    }
  });

  it("preserves preferences while mapping existing answers", () => {
    const mapped = answersToBrief({ topic: "Moon", lesson_length: "5" }, brief);
    expect(mapped).toMatchObject({
      topic: "Moon",
      brief_schema_version: 2,
      duration: "1m",
      days_per_week: 4,
      lesson_length: "5",
      character_id: null,
      lesson_styles: ["quiz", "visual"],
    });
    expect(brief.topic).toBe("Astronomy");
  });
});
