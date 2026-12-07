import { useState } from "react";
import { useUiPreferences } from "../design/localization/Preferences";
import { LessonEstimateChip } from "./LessonEstimateChip";
import {
  lessonLengthApi,
  lessonLengths,
  type LessonLength,
} from "./lessonLength";

/** Course settings: the length of each new Lesson and what one Lesson costs. */
export function CourseLessonLength({
  courseId,
  lessonLength,
  onChanged,
}: {
  courseId: string;
  lessonLength: LessonLength;
  onChanged?: (next: LessonLength) => void;
}) {
  const { t } = useUiPreferences();
  const [value, setValue] = useState(lessonLength);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(next: LessonLength) {
    if (next === value || pending) return;
    setPending(true);
    setFailed(false);
    try {
      await lessonLengthApi.setLength(courseId, next);
      setValue(next);
      onChanged?.(next);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <fieldset
      className="course-lesson-length"
      role="radiogroup"
      aria-label={t("lesson.length.label")}
      disabled={pending}
    >
      <legend>{t("lesson.length.label")}</legend>
      {lessonLengths.map((length) => (
        <label key={length}>
          <input
            type="radio"
            name={`lesson-length-${courseId}`}
            checked={value === length}
            onChange={() => void choose(length)}
          />
          {t(`lesson.length.${length}`)}
        </label>
      ))}
      <p className="muted">{t("lesson.length.note")}</p>
      <LessonEstimateChip
        courseId={courseId}
        lessonLength={value}
        surface="course_settings"
      />
      {failed && (
        <p role="alert" className="feedback badge-danger">
          {t("lesson.length.error")}
        </p>
      )}
    </fieldset>
  );
}
