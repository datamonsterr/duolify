import type { ActivityItem } from "./types";

// N4 activity row label map: plain learner copy per ledger kind. Ledger references,
// request ids, provider ids and raw kinds never reach the screen.
export type ActivityLabel = {
  activity: string;
  detail: string | undefined;
  source: string;
};

const INTERNAL_TOKEN =
  /[0-9a-f]{8}-|^[A-Za-z0-9_-]*:[A-Za-z_][A-Za-z0-9_:.-]*$|^(?:re|dp|ch|pi|py|cs|in|sub|evt|txn)_[A-Za-z0-9_]+$/i;
const SUBJECT_HINTS: [RegExp, string][] = [
  [/:content\b/, "Lesson"],
  [/:(?:narration|audio)\b/, "Narration"],
  [/:outline\b/, "Course outline"],
  [/:preview\b/, "Course preview"],
  [/:tutor\b/, "Tutor chat"],
  [/:note\b/, "Quick note"],
];

function scrub(text: string | undefined) {
  let hint = "";
  const kept: string[] = [];
  for (const token of (text ?? "").split(/\s+/).filter(Boolean)) {
    if (INTERNAL_TOKEN.test(token)) {
      hint ||= SUBJECT_HINTS.find(([re]) => re.test(token))?.[1] ?? "";
    } else {
      kept.push(token);
    }
  }
  const clean = kept
    .join(" ")
    .replace(/(?:\s*·)+(?=\s*·|\s*$)/g, "")
    .replace(/^\s*·\s*/, "")
    .trim();
  return { clean, hint };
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
  const { clean, hint } = scrub(activity);
  return capital(clean.replace(verb, "").trim()) || hint;
}

export function activityLabel(item: ActivityItem): ActivityLabel {
  const detail = scrub(item.detail).clean || undefined;
  const source = pool(item.source);
  switch (item.kind) {
    case "reserve": {
      const what = subject(item.activity, /^Reserved\s*·?\s*/i);
      return { activity: `Reserved · ${what || "Lesson"}`, detail, source };
    }
    case "spend":
      return {
        activity: subject(item.activity, /^Settled\s*·?\s*/i) || "Credits used",
        detail,
        source,
      };
    case "release":
      return { activity: "Unused reserve returned", detail, source };
    case "daily_grant":
      return { activity: "Daily free credits", detail, source: "Daily" };
    case "expire":
      return { activity: "Daily credits ended", detail, source: "Daily" };
    case "check_in_grant":
      return { activity: "Daily check-in", detail, source: "Check-in" };
    case "check_in_bonus":
      return { activity: "First check-in bonus", detail, source: "Check-in" };
    case "purchase": {
      const pack = /(\d[\d,]*)\s*pack/i.exec(scrub(item.activity).clean)?.[1];
      return {
        activity: pack ? `Credit pack · ${pack}` : "Credit pack",
        detail,
        source: "Purchased",
      };
    }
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
