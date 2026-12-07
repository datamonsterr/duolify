import { session } from "../accounts/session";

export type LessonLength = "short" | "medium" | "long";
export const lessonLengths: LessonLength[] = ["short", "medium", "long"];
export type EstimateSurface = "preview" | "outline_confirm" | "course_settings";

/** Credit estimate for one Lesson (not a quote: nothing is reserved). */
export type LessonEstimate = {
  course_id?: string;
  lesson_length: LessonLength;
  narration: boolean;
  credits: number;
  content_credits: number;
  narration_credits: number;
  pricing_version: string;
};

export function isLessonLength(value: unknown): value is LessonLength {
  return lessonLengths.includes(value as LessonLength);
}

const arabicDigits = "٠١٢٣٤٥٦٧٨٩";

/**
 * The brief keeps free text ("5 minutes"); the API seeds the Course the same way. The first number
 * and its unit count wherever they sit ("about 5 minutes", "~5 min", "1 hour", "30 seconds"); hours and
 * seconds become minutes, no unit means minutes. Up to 6 minutes is short, up to 12 medium, else long,
 * so the suggested answers 5, 10 and 15 minutes give short, medium and long.
 */
export function lengthFromBrief(text: string | undefined): LessonLength {
  const value = (text ?? "")
    .replace(/[٠-٩]/g, (digit) => String(arabicDigits.indexOf(digit)))
    .trim()
    .toLowerCase();
  if (isLessonLength(value)) return value;
  const found = /(\d+(?:[.,]\d+)?)\s*([^\d\s.,;:()~-]*)/.exec(value);
  if (!found) return "medium";
  let minutes = Number(found[1].replace(",", "."));
  if (found[2].startsWith("h") || found[2].startsWith("ساع")) minutes *= 60;
  else if (found[2].startsWith("s") || found[2].startsWith("ثان"))
    minutes /= 60;
  return minutes <= 6 ? "short" : minutes <= 12 ? "medium" : "long";
}

/** Fired after the Learner saves the narration setting, so visible estimates refetch. */
export const narrationChangedEvent = "duolify:narration-changed";
export function notifyNarrationChanged() {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(narrationChangedEvent));
}

export const lessonLengthApi = {
  estimate: (options: { courseId?: string; lessonLength?: LessonLength }) =>
    options.courseId
      ? session.request<LessonEstimate>(
          `/v1/courses/${encodeURIComponent(options.courseId)}/lesson-estimate`,
        )
      : session.request<LessonEstimate>(
          `/v1/lesson-estimate?lesson_length=${options.lessonLength ?? "medium"}`,
        ),
  setLength: (courseId: string, lessonLength: LessonLength) =>
    session.request<{ lesson_length: LessonLength }>(
      `/v1/courses/${encodeURIComponent(courseId)}/lesson-length`,
      "PUT",
      { lesson_length: lessonLength },
    ),
};
