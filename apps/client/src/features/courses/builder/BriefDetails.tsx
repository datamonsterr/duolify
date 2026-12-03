import type { ReactNode } from "react";
import { Button } from "../../design/Button";
import { BlockRenderer } from "./blocks/BlockRenderer";
import { AssistantTurn, Receipt, type BriefStepProps } from "./BriefQuestions";
import {
  CONFIRMATION,
  clampDays,
  defaults,
  detailsSummary,
  durationIds,
  isConfirmationStale,
  label,
  lengthIds,
  localTurn,
  styleIds,
} from "./briefState";
import { ESTIMATE_POLICY_VERSION, estimateLessons } from "./estimate";
import { builderCopy as copy } from "./messages";

/** Step 2: duration, days a week with a live estimate, lesson length, styles. */
export function BriefDetails({
  sessionId,
  answers,
  revisions,
  editing,
  onAction,
  disabled,
  copy: c = copy,
  guideSlot,
  onMakePlan,
  onBack,
  busy = false,
}: BriefStepProps & {
  /** CB09 mounts the guide character picker here. */
  guideSlot?: ReactNode;
  onMakePlan: () => void;
  onBack: () => void;
  busy?: boolean;
}) {
  const options = { onAction, disabled };
  const confirmed = Array.isArray(answers[CONFIRMATION]);
  const reopened = editing === "details";
  const duration = String(answers.duration ?? defaults.duration);
  const days = clampDays(answers.days_per_week ?? defaults.days_per_week);
  const length = String(answers.lesson_length ?? defaults.lesson_length);
  const estimate_count = estimateLessons(duration, days) ?? 0;
  const scale = (
    field: "duration" | "days_per_week" | "lesson_length",
    rest: object,
  ) => (
    <BlockRenderer
      {...options}
      turn={localTurn(sessionId, field, {
        type: "ask.scale",
        action: "answer",
        target: field,
        payload: {
          checkpoint_id: field,
          field,
          estimate_count,
          estimate_policy_version: String(ESTIMATE_POLICY_VERSION),
          ...rest,
        },
      })}
    />
  );
  if (confirmed && !reopened)
    return (
      <>
        <AssistantTurn c={c}>
          <Receipt
            {...options}
            sessionId={sessionId}
            id="details"
            summary={detailsSummary(answers, c).join(" · ")}
            revision={Math.max(
              ...["duration", "days_per_week", "lesson_length"].map(
                (id) => revisions[id] ?? 1,
              ),
            )}
            stale={isConfirmationStale(answers[CONFIRMATION], revisions)}
          />
        </AssistantTurn>
      </>
    );
  return (
    <AssistantTurn c={c} step={c.stepDetails} bubble={c.askDetails}>
      <div className="bb-card builder-details-card">
        <div className="builder-details-pair">
          {scale("duration", { value: duration, choices: durationIds })}
          {scale("lesson_length", { value: length, choices: lengthIds })}
        </div>
        {scale("days_per_week", { value: days, min: 1, max: 7, step: 1 })}
        {guideSlot && <div data-slot="guide">{guideSlot}</div>}
        <BlockRenderer
          {...options}
          turn={localTurn(sessionId, "styles", {
            type: "ask.multi",
            action: "answer",
            target: "lesson_styles",
            payload: {
              checkpoint_id: "lesson_styles",
              prompt: c.stylesPrompt,
              options: styleIds.map((id) => ({ id, label: label(id, c) })),
              selected_ids: Array.isArray(answers.lesson_styles)
                ? answers.lesson_styles.filter((id) => styleIds.includes(id))
                : [],
              min: 0,
              max: styleIds.length,
            },
          })}
        />
        <div className="builder-details-actions">
          <Button onClick={onMakePlan} pending={busy} disabled={disabled}>
            {c.makePlan}
          </Button>
          <Button variant="secondary" onClick={onBack} disabled={disabled}>
            {c.back}
          </Button>
        </div>
      </div>
    </AssistantTurn>
  );
}
