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

/** The brief keeps free text ("5 minutes"); the API seeds the Course the same way. */
export function lengthFromBrief(text: string | undefined): LessonLength {
  const value = (text ?? "").trim().toLowerCase();
  if (isLessonLength(value)) return value;
  const minutes = /^(\d{1,3})/.exec(value)?.[1];
  if (!minutes) return "medium";
  const n = Number(minutes);
  return n <= 5 ? "short" : n <= 10 ? "medium" : "long";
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
