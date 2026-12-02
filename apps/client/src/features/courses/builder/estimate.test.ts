import { describe, expect, it } from "vitest";
import table from "../../../../../../services/api/internal/courses/testdata/schedule_estimate.json";
import {
  ESTIMATE_POLICY_VERSION,
  MAX_LESSONS,
  estimateLessons,
  planningWeeks,
} from "./estimate";

describe("schedule_estimate_boundaries", () => {
  it("matches the table shared with the Engine and the API", () => {
    expect(table.policy_version).toBe(ESTIMATE_POLICY_VERSION);
    expect(table.rows).toHaveLength(28);
    for (const row of table.rows) {
      expect(planningWeeks(row.duration)).toBe(row.weeks);
      expect(
        estimateLessons(row.duration, row.days_per_week),
        `${row.duration}/${row.days_per_week}`,
      ).toBe(row.lessons);
      expect(row.lessons).toBeLessThanOrEqual(MAX_LESSONS);
    }
  });

  it("keeps the documented examples", () => {
    expect(estimateLessons("2w", 1)).toBe(6);
    expect(estimateLessons("1m", 4)).toBe(14);
    expect(estimateLessons("ongoing", 7)).toBe(50);
    expect(estimateLessons("3m", 7)).toBe(76);
  });

  it("rounds to the nearest Lesson and never plans fewer than six", () => {
    expect(estimateLessons("1m", 5)).toBe(18);
    expect(estimateLessons("2w", 3)).toBe(6);
    expect(estimateLessons("3m", 3)).toBe(32);
    expect(estimateLessons("ongoing", 3)).toBe(22);
  });

  it("refuses unknown durations and out-of-range days", () => {
    for (const [duration, days] of [
      ["1y", 3],
      ["", 3],
      ["toString", 3],
      ["1m", 0],
      ["1m", 8],
      ["1m", 2.5],
      ["1m", Number.NaN],
    ] as const)
      expect(estimateLessons(duration, days)).toBeNull();
  });
});
