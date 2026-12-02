// Schedule estimate policy, version 1. One policy for every surface: the Engine (Rust) and the
// API (Go) implement the same formula and are tested against the same table,
// services/api/internal/courses/testdata/schedule_estimate.json. A generated plan must contain
// exactly this many Lessons, so the number shown before planning is the number planned.
export const ESTIMATE_POLICY_VERSION = 1;
export const MIN_LESSONS = 6;
export const MAX_LESSONS = 76;

export type Duration = "2w" | "1m" | "3m" | "ongoing";

/** Planning weeks; ongoing is an initial eight-week horizon, never an unbounded course. */
const WEEKS: Record<Duration, number> = {
  "2w": 2,
  "1m": 4,
  "3m": 12,
  ongoing: 8,
};

export function planningWeeks(duration: string): number | null {
  return Object.prototype.hasOwnProperty.call(WEEKS, duration)
    ? WEEKS[duration as Duration]
    : null;
}

/**
 * max(6, round(weeks * days_per_week * 0.9)), positive halves rounded up. Integer arithmetic
 * avoids binary floating-point drift: round(x * 0.9) is floor((x * 9 + 5) / 10).
 * Returns null for an unknown duration or days outside 1 to 7.
 */
export function estimateLessons(
  duration: string,
  daysPerWeek: number,
): number | null {
  const weeks = planningWeeks(duration);
  if (
    weeks === null ||
    !Number.isInteger(daysPerWeek) ||
    daysPerWeek < 1 ||
    daysPerWeek > 7
  )
    return null;
  return Math.max(MIN_LESSONS, Math.floor((weeks * daysPerWeek * 9 + 5) / 10));
}
