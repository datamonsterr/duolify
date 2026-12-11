import { session } from "../accounts/session";

export type IdeaStatus = "present" | "partial" | "absent";
export type GradeResult =
  | {
      self_check: false;
      ideas: { id: string; status: IdeaStatus }[];
      misconception: boolean;
      coverage: number;
    }
  | {
      self_check: true;
      reason: "unavailable" | "lesson_limit" | "daily_limit" | "offline";
    };

const statuses = new Set(["present", "partial", "absent"]);

function valid(value: unknown, ids: string[]): value is GradeResult {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.self_check === true)
    return ["unavailable", "lesson_limit", "daily_limit"].includes(
      String(v.reason),
    );
  return (
    v.self_check === false &&
    typeof v.misconception === "boolean" &&
    typeof v.coverage === "number" &&
    v.coverage >= 0 &&
    v.coverage <= 1 &&
    Array.isArray(v.ideas) &&
    v.ideas.length === ids.length &&
    v.ideas.every(
      (idea, i) =>
        !!idea &&
        typeof idea === "object" &&
        (idea as { id?: unknown }).id === ids[i] &&
        statuses.has(String((idea as { status?: unknown }).status)),
    )
  );
}

/** Grades one free-text answer. Every failure fails open to the self-check list. */
export async function gradeAnswer(input: {
  courseId: string;
  lessonId: string;
  kind: "explain_why" | "free_recall";
  answer: string;
  input: "text" | "voice";
  ideaIds: string[];
}): Promise<GradeResult> {
  if (typeof navigator !== "undefined" && !navigator.onLine)
    return { self_check: true, reason: "offline" };
  try {
    const result = await session.request<unknown>(
      `/v1/courses/${encodeURIComponent(input.courseId)}/lessons/${encodeURIComponent(input.lessonId)}/interactions/${input.kind}/grade`,
      "POST",
      { answer: input.answer, input: input.input },
    );
    if (valid(result, input.ideaIds)) return result;
  } catch {
    /* Fall through to the self-check list. */
  }
  return {
    self_check: true,
    reason:
      typeof navigator !== "undefined" && !navigator.onLine
        ? "offline"
        : "unavailable",
  };
}
