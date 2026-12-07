import { describe, expect, it } from "vitest";
import { activityLabel } from "./activityLabels";
import type { ActivityItem } from "./types";

const UUID = "6f138569-1c4e-4c58-9a1b-0d6f0b1a2c3d";
const row = (over: Partial<ActivityItem>): ActivityItem => ({
  id: 1,
  date: "Dec 3 · 19:35",
  activity: "",
  source: "Purchased",
  amount_display: "+1",
  amount: 1,
  kind: "spend",
  ...over,
});

// N4 activity row label map: one plain learner label per ledger kind.
describe("N4 activity label map", () => {
  it("reserve shows what is held", () => {
    expect(
      activityLabel(
        row({ kind: "reserve", activity: "Reserved · Lesson 3", amount: -90 }),
      ),
    ).toMatchObject({ activity: "Reserved · Lesson 3" });
  });
  it("reserve never shows a ledger reference", () => {
    expect(
      activityLabel(
        row({
          kind: "reserve",
          activity: `Reserved · ${UUID}:content:164`,
          amount: -90,
        }),
      ).activity,
    ).toBe("Reserved · Lesson");
  });
  it("spend (settle) shows the subject, not the ledger reference", () => {
    expect(
      activityLabel(
        row({ kind: "spend", activity: `Settled · ${UUID}:content:164` }),
      ).activity,
    ).toBe("Lesson");
    expect(
      activityLabel(row({ kind: "spend", activity: "Settled · tutor chat" }))
        .activity,
    ).toBe("Tutor chat");
    expect(
      activityLabel(
        row({ kind: "spend", activity: "Settled · 6f138569-…:content:164" }),
      ).activity,
    ).toBe("Lesson");
  });
  it("release says the unused reserve returned", () => {
    expect(
      activityLabel(
        row({ kind: "release", activity: "Released · unused outline reserve" }),
      ).activity,
    ).toBe("Unused reserve returned");
  });
  it("daily_grant is a Daily source", () => {
    expect(
      activityLabel(
        row({ kind: "daily_grant", activity: "Daily free credits granted" }),
      ),
    ).toMatchObject({ activity: "Daily free credits", source: "Daily" });
  });
  it("check_in_grant is a Check-in source, never Purchased", () => {
    expect(
      activityLabel(
        row({ kind: "check_in_grant", activity: "Daily check-in Credits" }),
      ),
    ).toMatchObject({ activity: "Daily check-in", source: "Check-in" });
  });
  it("check_in_bonus is a Check-in source", () => {
    expect(
      activityLabel(
        row({ kind: "check_in_bonus", source: "Check-in Credits" }),
      ),
    ).toMatchObject({ activity: "First check-in bonus", source: "Check-in" });
  });
  it("purchase is a Purchased credit pack", () => {
    expect(
      activityLabel(
        row({
          kind: "purchase",
          activity: "Purchase · 400 pack · verified",
          source: "Web card",
        }),
      ),
    ).toMatchObject({ activity: "Credit pack · 400", source: "Purchased" });
    expect(
      activityLabel(
        row({ kind: "purchase", activity: `Purchase · cs_${UUID}` }),
      ).activity,
    ).toBe("Credit pack");
  });
  it("subscription_grant is a Subscription source", () => {
    expect(
      activityLabel(
        row({ kind: "subscription_grant", activity: `Subscription · ${UUID}` }),
      ),
    ).toMatchObject({
      activity: "Monthly plan credits",
      source: "Subscription",
    });
  });
  it("refund hides provider ids and operator notes", () => {
    expect(
      activityLabel(
        row({
          kind: "refund",
          activity: "Refund · re_123abc",
          detail: "Operator note",
        }),
      ),
    ).toEqual({ activity: "Refund", detail: undefined, source: "Purchased" });
  });
  it("chargeback and dispute collapse to Chargeback", () => {
    for (const kind of ["chargeback", "dispute"]) {
      expect(activityLabel(row({ kind, activity: "x_dp_1" })).activity).toBe(
        "Chargeback",
      );
    }
  });
  it("expire says daily credits ended", () => {
    expect(
      activityLabel(row({ kind: "expire", activity: "Expired · daily free" })),
    ).toMatchObject({ activity: "Daily credits ended", source: "Daily" });
  });
  it("reward is a historical streak reward", () => {
    expect(
      activityLabel(
        row({ kind: "reward", activity: "Streak reward (historical)" }),
      ).activity,
    ).toBe("Streak reward");
  });
  it("unknown kinds fall back to plain copy, never the raw kind", () => {
    const l = activityLabel(
      row({ kind: "mystery_kind", activity: `mystery_kind · ${UUID}` }),
    );
    expect(l.activity).toBe("Credit activity");
    expect(JSON.stringify(l)).not.toMatch(/mystery_kind|[0-9a-f]{8}-/);
  });
  it("normalizes the source pool names", () => {
    const s = (source: string) =>
      activityLabel(
        row({ kind: "spend", activity: "Settled · tutor chat", source }),
      ).source;
    expect(s("Daily free")).toBe("Daily");
    expect(s("Plus plan")).toBe("Subscription");
    expect(s("Check-in Credits")).toBe("Check-in");
    expect(s("Web card")).toBe("Purchased");
  });
  it("scrubs ids from detail", () => {
    expect(
      activityLabel(
        row({
          kind: "spend",
          activity: "Settled · tutor chat",
          detail: `Daily free · ${UUID}:content:1`,
        }),
      ).detail,
    ).toBe("Daily free");
  });
});
