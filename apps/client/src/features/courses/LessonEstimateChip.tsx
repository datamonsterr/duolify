import { useEffect, useRef, useState } from "react";
import { trackLessonEstimateShown } from "../../lib/analytics";
import { useUiPreferences } from "../design/localization/Preferences";
import {
  lessonLengthApi,
  type EstimateSurface,
  type LessonEstimate,
  type LessonLength,
} from "./lessonLength";

/** "About N Credits per Lesson" for a Course (by id) or for a brief length before the Course exists. */
export function LessonEstimateChip({
  courseId,
  lessonLength,
  surface,
}: {
  courseId?: string;
  lessonLength?: LessonLength;
  surface: EstimateSurface;
}) {
  const { t } = useUiPreferences();
  const [estimate, setEstimate] = useState<LessonEstimate | null>(null);
  const reported = useRef("");
  useEffect(() => {
    let current = true;
    void lessonLengthApi
      .estimate({ courseId, lessonLength })
      .then((value) => {
        if (current) setEstimate(value);
      })
      .catch(() => {
        if (current) setEstimate(null);
      });
    return () => {
      current = false;
    };
  }, [courseId, lessonLength]);
  useEffect(() => {
    if (!estimate) return;
    const key = `${surface}|${courseId ?? ""}|${estimate.lesson_length}|${estimate.credits}`;
    if (reported.current === key) return;
    reported.current = key;
    trackLessonEstimateShown({
      course_id: courseId,
      lesson_length: estimate.lesson_length,
      credits: estimate.credits,
      surface,
    });
  }, [estimate, courseId, surface]);
  if (!estimate) return null;
  return (
    <p className="lesson-estimate badge" role="status" data-surface={surface}>
      {t("lesson.estimate", { count: estimate.credits })}
    </p>
  );
}
