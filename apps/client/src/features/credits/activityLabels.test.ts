import { describe, expect, it } from "vitest";
import { activityAmount, activityLabel } from "./activityLabels";
import { createFormatter, loadArabic } from "../design/localization/messages";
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
const en = createFormatter("en");
const label = (item: ActivityItem) => activityLabel(item, en);

// N4 activity row label map: one plain learner label per ledger kind.
describe("N4 activity label map", () => {
  it("reserve keeps learner-safe copy from the API", () => {
    expect(
      label(
        row({ kind: "reserve", activity: "Reserved · Lesson 3", amount: -90 }),
      ),
    ).toMatchObject({ activity: "Reserved · Lesson 3" });
  });
  it("reserve with only a ledger reference gets neutral copy, not a guessed lesson", () => {
    expect(
      label(
        row({
          kind: "reserve",
          activity: `Reserved · ${UUID}:content:164`,
          amount: -90,
        }),
      ).activity,
    ).toBe("Reserved · AI action");
  });
  it("spend (settle) shows learner-safe copy, neutral for old reference rows", () => {
    expect(
      label(row({ kind: "spend", activity: `Settled · ${UUID}:content:164` }))
        .activity,
    ).toBe("Credits used");
    expect(
      label(row({ kind: "spend", activity: "Settled · tutor chat" })).activity,
    ).toBe("Tutor chat");
    expect(
      label(
        row({ kind: "spend", activity: "Settled · 6f138569-…:content:164" }),
      ).activity,
    ).toBe("Credits used");
  });
  it("release labels the gross entry as a released hold", () => {
    expect(
      label(
        row({ kind: "release", activity: "Released · unused outline reserve" }),
      ).activity,
    ).toBe("Hold released");
  });
  it("daily_grant is a Daily source", () => {
    expect(
      label(
        row({ kind: "daily_grant", activity: "Daily free credits granted" }),
      ),
    ).toMatchObject({ activity: "Daily free credits", source: "Daily" });
  });
  it("check_in_grant is a Check-in source, never Purchased", () => {
    expect(
      label(
        row({ kind: "check_in_grant", activity: "Daily check-in Credits" }),
      ),
    ).toMatchObject({ activity: "Daily check-in", source: "Check-in" });
  });
  it("check_in_bonus is a Check-in source", () => {
    expect(
      label(row({ kind: "check_in_bonus", source: "Check-in Credits" })),
    ).toMatchObject({ activity: "First check-in bonus", source: "Check-in" });
  });
  it("purchase formats the pack from the numeric amount, not from copy", () => {
    expect(
      label(
        row({
          kind: "purchase",
          activity: "Purchase · verified",
          source: "Web card",
          amount: 400,
        }),
      ),
    ).toMatchObject({ activity: "Credit pack · 400", source: "Purchased" });
    expect(
      label(
        row({
          kind: "purchase",
          activity: `Purchase · cs_${UUID}`,
          amount: 1200,
        }),
      ).activity,
    ).toBe("Credit pack · 1,200");
    expect(
      label(
        row({ kind: "purchase", activity: "Purchase · 99 pack", amount: 500 }),
      ).activity,
    ).toBe("Credit pack · 500");
  });
  it("subscription_grant is a Subscription source", () => {
    expect(
      label(
        row({ kind: "subscription_grant", activity: `Subscription · ${UUID}` }),
      ),
    ).toMatchObject({
      activity: "Monthly plan credits",
      source: "Subscription",
    });
  });
  it("refund hides provider ids and operator notes", () => {
    expect(
      label(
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
      expect(label(row({ kind, activity: "x_dp_1" })).activity).toBe(
        "Chargeback",
      );
    }
  });
  it("expire says daily credits ended", () => {
    expect(
      label(row({ kind: "expire", activity: "Expired · daily free" })),
    ).toMatchObject({ activity: "Daily credits ended", source: "Daily" });
  });
  it("reward is a historical streak reward", () => {
    expect(
      label(row({ kind: "reward", activity: "Streak reward (historical)" }))
        .activity,
    ).toBe("Streak reward");
  });
  it("unknown kinds fall back to plain copy, never the raw kind", () => {
    const l = label(
      row({ kind: "mystery_kind", activity: `mystery_kind · ${UUID}` }),
    );
    expect(l.activity).toBe("Credit activity");
    expect(JSON.stringify(l)).not.toMatch(/mystery_kind|[0-9a-f]{8}-/);
  });
  it("normalizes the source pool names", () => {
    const s = (source: string) =>
      label(row({ kind: "spend", activity: "Settled · tutor chat", source }))
        .source;
    expect(s("Daily free")).toBe("Daily");
    expect(s("Plus plan")).toBe("Subscription");
    expect(s("Check-in Credits")).toBe("Check-in");
    expect(s("Web card")).toBe("Purchased");
  });
  it("scrubs ids from detail", () => {
    expect(
      label(
        row({
          kind: "spend",
          activity: "Settled · tutor chat",
          detail: `Daily free · ${UUID}:content:1`,
        }),
      ).detail,
    ).toBe("Daily free");
  });
});

describe("activity amounts from numeric data", () => {
  it("formats signed values and the held state without trusting amount_display", () => {
    expect(
      activityAmount(row({ amount: 180, amount_display: "oops" }), en),
    ).toBe("+180");
    expect(
      activityAmount(row({ amount: -70, amount_display: "oops" }), en),
    ).toBe("−70");
    expect(
      activityAmount(
        row({ kind: "reserve", amount: -90, amount_display: "x" }),
        en,
      ),
    ).toBe("−90 held");
    expect(activityAmount(row({ amount: 1600 }), en)).toBe("+1,600");
  });
  it("uses Arabic plural forms for held credits", async () => {
    await loadArabic();
    const ar = createFormatter("ar");
    const two = activityAmount(row({ kind: "reserve", amount: -2 }), ar);
    const ten = activityAmount(row({ kind: "reserve", amount: -10 }), ar);
    expect(two).not.toMatch(/held/);
    expect(two.replace(/[\d٠-٩]+/g, "N")).not.toBe(
      ten.replace(/[\d٠-٩]+/g, "N"),
    );
  });
});
