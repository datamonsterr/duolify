import { createFormatter } from "../design/localization/messages";
import type { ActivityItem } from "./types";

type Fmt = Pick<ReturnType<typeof createFormatter>, "number" | "t">;
const english = createFormatter("en");

// N4 activity row label map: plain learner copy per ledger kind. Ledger references,
// request ids, provider ids and raw kinds never reach the screen.
export type ActivityLabel = {
  activity: string;
  detail: string | undefined;
  source: string;
};

const INTERNAL_TOKEN =
  /[0-9a-f]{8}-|^[A-Za-z0-9_-]*:[A-Za-z_][A-Za-z0-9_:.-]*$|^(?:re|dp|ch|pi|py|cs|in|sub|evt|txn)_[A-Za-z0-9_]+$/i;
function scrub(text: string | undefined) {
  const kept: string[] = [];
  for (const token of (text ?? "").split(/\s+/).filter(Boolean)) {
    // The ledger reference does not say what the action was (":content:" also covers
    // tutor chat, notes and previews), so it is dropped and the copy stays neutral.
    if (!INTERNAL_TOKEN.test(token)) kept.push(token);
  }
  const clean = kept
    .join(" ")
    .replace(/(?:\s*·)+(?=\s*·|\s*$)/g, "")
    .replace(/^\s*·\s*/, "")
    .trim();
  return { clean };
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The pool the credits came from, in the words used on the canvas.
function pool(source: string) {
  const s = scrub(source).clean.toLowerCase();
  if (/daily/.test(s)) return "Daily";
  if (/check/.test(s)) return "Check-in";
  if (/plan|subscri/.test(s)) return "Subscription";
  if (/purchas|card|pack|web|store/.test(s) || !s) return "Purchased";
  return capital(s);
}

function subject(activity: string, verb: RegExp) {
  return capital(scrub(activity).clean.replace(verb, "").trim());
}

export function activityLabel(
  item: ActivityItem,
  fmt: Fmt = english,
): ActivityLabel {
  const detail = scrub(item.detail).clean || undefined;
  const source = pool(item.source);
  switch (item.kind) {
    case "reserve": {
      const what = subject(item.activity, /^Reserved\s*·?\s*/i);
      return { activity: `Reserved · ${what || "AI action"}`, detail, source };
    }
    case "spend":
      return {
        activity: subject(item.activity, /^Settled\s*·?\s*/i) || "Credits used",
        detail,
        source,
      };
    case "release":
      return { activity: "Hold released", detail, source };
    case "daily_grant":
      return { activity: "Daily free credits", detail, source: "Daily" };
    case "expire":
      return { activity: "Daily credits ended", detail, source: "Daily" };
    case "check_in_grant":
      return { activity: "Daily check-in", detail, source: "Check-in" };
    case "check_in_bonus":
      return { activity: "First check-in bonus", detail, source: "Check-in" };
    case "purchase":
      return {
        activity: `Credit pack · ${fmt.number(Math.abs(item.amount))}`,
        detail,
        source: "Purchased",
      };
    case "subscription_grant":
      return {
        activity: "Monthly plan credits",
        detail,
        source: "Subscription",
      };
    case "refund":
      return { activity: "Refund", detail: undefined, source };
    case "chargeback":
    case "dispute":
      return { activity: "Chargeback", detail: undefined, source };
    case "reward":
      return { activity: "Streak reward", detail, source: "Reward" };
    default:
      return { activity: "Credit activity", detail: undefined, source };
  }
}

// Signed amount from numeric data; the API's amount_display is English text and not trusted.
export function activityAmount(item: ActivityItem, fmt: Fmt = english) {
  const sign = item.amount < 0 ? "\u2212" : "+";
  const size = Math.abs(item.amount);
  return item.kind === "reserve"
    ? `${sign}${fmt.t("wallet.held", { count: size })}`
    : `${sign}${fmt.number(size)}`;
}
