import type { ReactNode } from "react";
import { BlockRenderer, type BlockOptions } from "./blocks/BlockRenderer";
import { BuilderTurn } from "./BuilderLayout";
import { MascotAvatar } from "../../../components/mascot";
import {
  focusIds,
  focusSummary,
  guidedDone,
  hasText,
  label,
  localTurn,
  purposeIds,
  purposeSummary,
  type Answers,
  type Editing,
} from "./briefState";
import { builderCopy as copy, type BuilderCopy } from "./messages";

export type BriefStepProps = Pick<BlockOptions, "onAction" | "disabled"> & {
  sessionId: string;
  answers: Answers;
  revisions: Record<string, number>;
  editing: Editing;
  copy?: BuilderCopy;
};

export const AssistantTurn = ({
  step,
  bubble,
  children,
  c = copy,
}: {
  step?: string;
  bubble?: ReactNode;
  children?: ReactNode;
  c?: BuilderCopy;
}) => (
  <BuilderTurn
    avatar={<MascotAvatar size={32} />}
    author={c.author}
    step={step}
    bubble={bubble}
  >
    {children}
  </BuilderTurn>
);

/** Receipt for an answered checkpoint; Edit asks the host to reopen that step. */
export function Receipt({
  sessionId,
  id,
  summary,
  revision,
  stale = false,
  ...options
}: Pick<BlockOptions, "onAction" | "disabled"> & {
  sessionId: string;
  id: string;
  summary: string;
  revision: number;
  stale?: boolean;
}) {
  return (
    <BlockRenderer
      {...options}
      turn={localTurn(sessionId, `receipt-${id}`, {
        type: "ask.receipt",
        action: "edit_checkpoint",
        target: id,
        payload: {
          checkpoint_id: id,
          answer_revision: Math.max(1, revision),
          summary,
          stale,
        },
      })}
    />
  );
}

/** Step 1: topic handoff, purpose (single, submits at once) and focus topics (multi). */
export function BriefQuestions({
  sessionId,
  answers,
  revisions,
  editing,
  onAction,
  disabled,
  copy: c = copy,
}: BriefStepProps) {
  const options = { onAction, disabled };
  const open = editing === "guided" || editing === "purpose";
  const askPurpose = !hasText(answers.purpose) || open;
  const askFocus = hasText(answers.purpose) && editing !== "purpose";
  const focusDone = guidedDone(answers) && !open;
  if (focusDone)
    return (
      <AssistantTurn c={c}>
        <Receipt
          {...options}
          sessionId={sessionId}
          id="guided"
          summary={`${purposeSummary(answers, c)} · ${focusSummary(answers, c)}`}
          revision={Math.max(
            revisions.purpose ?? 1,
            revisions.focus_topics ?? 1,
          )}
        />
      </AssistantTurn>
    );
  return (
    <>
      <AssistantTurn c={c} step={c.stepGuided} bubble={c.askPurpose}>
        {askPurpose ? (
          <BlockRenderer
            {...options}
            selectedId={String(answers.purpose ?? "")}
            turn={localTurn(sessionId, "purpose", {
              type: "ask.single",
              action: "answer",
              target: "purpose",
              payload: {
                checkpoint_id: "purpose",
                prompt: c.purposePrompt,
                options: purposeIds.map((id) => ({ id, label: label(id, c) })),
                allow_other: true,
              },
            })}
          />
        ) : (
          <Receipt
            {...options}
            sessionId={sessionId}
            id="purpose"
            summary={purposeSummary(answers, c)}
            revision={revisions.purpose ?? 1}
          />
        )}
      </AssistantTurn>
      {askFocus && (
        <AssistantTurn c={c} bubble={c.askFocus}>
          <BlockRenderer
            {...options}
            turn={localTurn(sessionId, "focus", {
              type: "ask.multi",
              action: "answer",
              target: "focus_topics",
              payload: {
                checkpoint_id: "focus_topics",
                prompt: c.focusPrompt,
                options: focusIds.map((id) => ({ id, label: label(id, c) })),
                selected_ids: Array.isArray(answers.focus_topics)
                  ? answers.focus_topics.filter((id) =>
                      (focusIds as readonly string[]).includes(id),
                    )
                  : [],
                min: 1,
                max: focusIds.length,
              },
            })}
          />
        </AssistantTurn>
      )}
    </>
  );
}
