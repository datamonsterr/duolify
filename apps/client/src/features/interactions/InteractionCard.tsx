import "./interactions.css";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../design/Button";
import { ActionFooter } from "../design/sheet/ActionFooter";
import { ModalDialog } from "../design/sheet/ModalDialog";
import { useUiPreferences } from "../design/localization/Preferences";
import { VoiceButton } from "../voice/VoiceButton";
import { trackInteraction } from "../../lib/analytics";
import type { Interaction } from "../player/manifest";
import { gradeAnswer, type GradeResult } from "./api";

type FreeText = Extract<Interaction, { kind: "explain_why" | "free_recall" }>;
type Guess = Extract<Interaction, { kind: "guess_first" }>;
type Props = {
  card: Interaction;
  courseId: string;
  lessonId: string;
  /** The Slide may play again (guess answered); the card can stay up as a banner. */
  onResume: () => void;
  /** The card is gone; resume if the Slide has not already. */
  onClose: () => void;
  /** Where focus goes when the card closes (it opens on its own, so there is no opener). */
  returnFocus?: () => HTMLElement | null;
};

/** Native KR-2 checkpoint card, drawn outside the sandboxed Slide frame. Never gates anything. */
export function InteractionCard(props: Props) {
  return props.card.kind === "guess_first" ? (
    <GuessFirstCard {...props} card={props.card} />
  ) : (
    <FreeTextCard {...props} card={props.card} />
  );
}

function GuessFirstCard({
  card,
  lessonId,
  onResume,
  onClose,
  returnFocus,
}: Props & { card: Guess }) {
  const { t } = useUiPreferences();
  const title = useId();
  const continueButton = useRef<HTMLButtonElement>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const correct = picked === card.answer_index;
  useEffect(() => {
    if (picked === null) return;
    const button = continueButton.current;
    button?.focus();
    return () => {
      const active = document.activeElement;
      if (!active || active === document.body || active === button)
        returnFocus?.()?.focus();
    };
  }, [picked, returnFocus]);
  useEffect(() => {
    if (picked === null || hovered || focused) return;
    const timer = window.setTimeout(onClose, 6000);
    return () => window.clearTimeout(timer);
  }, [picked, hovered, focused, onClose]);
  if (picked !== null)
    return (
      <aside
        className="interaction-banner"
        role="status"
        data-testid="interaction-card"
        data-kind={card.kind}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setFocused(false);
          }
        }}
      >
        <strong>
          {correct
            ? t("interaction.guess_right")
            : t("interaction.guess_wrong")}
        </strong>
        <span>{t("interaction.no_score")}</span>
        <Button ref={continueButton} variant="quiet" onClick={onClose}>
          {t("interaction.continue")}
        </Button>
      </aside>
    );
  const skip = () => {
    trackInteraction({
      event: "guess_first_answered",
      lesson_id: lessonId,
      correct: false,
      skipped: true,
    });
    onClose();
  };
  return (
    <ModalDialog
      className="interaction-card"
      onClose={skip}
      returnFocus={returnFocus}
      aria-labelledby={title}
      data-testid="interaction-card"
      data-kind={card.kind}
    >
      <>
        <p className="interaction-eyebrow">
          {t("interaction.guess_first.title")}
        </p>
        <h2 id={title} dir="auto">
          {card.prompt}
        </h2>
        <div className="interaction-choices">
          {card.choices.map((choice, i) => (
            <button
              key={i}
              type="button"
              className="interaction-choice"
              dir="auto"
              onClick={() => {
                trackInteraction({
                  event: "guess_first_answered",
                  lesson_id: lessonId,
                  correct: i === card.answer_index,
                  skipped: false,
                });
                setPicked(i);
                onResume();
              }}
            >
              {choice}
            </button>
          ))}
        </div>
        <ActionFooter>
          <Button
            variant="quiet"
            onClick={() => {
              trackInteraction({
                event: "guess_first_answered",
                lesson_id: lessonId,
                correct: false,
                skipped: true,
              });
              onClose();
            }}
          >
            {t("interaction.skip")}
          </Button>
        </ActionFooter>
      </>
    </ModalDialog>
  );
}

type Phase =
  | { name: "ask" }
  | { name: "checking" }
  | { name: "result"; result: GradeResult };

function FreeTextCard({
  card,
  courseId,
  lessonId,
  onClose,
  returnFocus,
}: Props & { card: FreeText }) {
  const { t } = useUiPreferences();
  const title = useId();
  const field = useId();
  const [answer, setAnswer] = useState("");
  const [input, setInput] = useState<"text" | "voice">("text");
  // Offline there is nothing to grade with: go straight to the self-check list.
  const [phase, setPhase] = useState<Phase>(() =>
    typeof navigator !== "undefined" && !navigator.onLine
      ? { name: "result", result: { self_check: true, reason: "offline" } }
      : { name: "ask" },
  );
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const report = (coverage: number, skipped: boolean) => {
    if (card.kind === "explain_why")
      trackInteraction({
        event: "explain_why_submitted",
        lesson_id: lessonId,
        coverage,
        skipped,
        input,
      });
    else
      trackInteraction({
        event: "free_recall_submitted",
        lesson_id: lessonId,
        coverage,
        skipped,
      });
  };
  // A dismissed card ignores a late grade: the Learner already moved on.
  const dismissed = useRef(false);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const submit = async () => {
    const text = answer.trim();
    if (!text) return;
    setPhase({ name: "checking" });
    const result = await gradeAnswer({
      courseId,
      lessonId,
      kind: card.kind,
      answer: text,
      input,
      ideaIds: card.key_ideas.map((idea) => idea.id),
    });
    if (dismissed.current) return;
    setPhase({ name: "result", result });
  };
  const result = phase.name === "result" ? phase.result : null;
  useEffect(() => {
    if (result) statusRef.current?.focus();
  }, [result]);
  const statusText = !result
    ? ""
    : result.self_check
      ? t(
          result.reason === "offline"
            ? "interaction.self_check_offline"
            : result.reason === "unavailable"
              ? "interaction.self_check"
              : "interaction.self_check_limit",
        )
      : t("interaction.coverage", {
          covered: result.ideas.filter((i) => i.status === "present").length,
          total: result.ideas.length,
        });
  const finish = () => {
    if (result?.self_check)
      report(
        Math.round((ticked.size / card.key_ideas.length) * 100) / 100,
        false,
      );
    onClose();
  };
  // Escape, the scrim and Skip all dismiss, also while a grade is pending.
  const dismiss = () => {
    if (result) finish();
    else {
      dismissed.current = true;
      report(0, true);
      onClose();
    }
  };
  return (
    <ModalDialog
      className="interaction-card"
      onClose={dismiss}
      returnFocus={returnFocus}
      aria-labelledby={title}
      aria-busy={phase.name === "checking"}
      data-testid="interaction-card"
      data-kind={card.kind}
    >
      <>
        <p className="interaction-eyebrow">
          {t(
            card.kind === "explain_why"
              ? "interaction.explain_why.title"
              : "interaction.free_recall.title",
          )}
        </p>
        <h2 id={title} dir="auto">
          {card.prompt}
        </h2>
        <p
          ref={statusRef}
          className="interaction-live"
          role="status"
          tabIndex={-1}
        >
          {statusText}
        </p>
        {!result ? (
          <>
            <label htmlFor={field}>{t("interaction.answer_label")}</label>
            <textarea
              id={field}
              className="interaction-answer"
              dir="auto"
              value={answer}
              maxLength={2000}
              rows={4}
              disabled={phase.name === "checking"}
              onChange={(event) => {
                setAnswer(event.currentTarget.value);
              }}
            />
            <VoiceButton
              purpose="tutor"
              entryPoint="interaction_card"
              lessonId={lessonId}
              disabled={phase.name === "checking"}
              onTranscript={({ text }) => {
                setInput("voice");
                setAnswer((current) =>
                  (current ? `${current} ${text}` : text).slice(0, 2000),
                );
              }}
            />
            <ActionFooter>
              <Button variant="quiet" onClick={dismiss}>
                {t("interaction.skip")}
              </Button>
              <Button
                pending={phase.name === "checking"}
                disabled={!answer.trim()}
                onClick={() => void submit()}
              >
                {t("interaction.submit")}
              </Button>
            </ActionFooter>
          </>
        ) : result.self_check ? (
          <>
            <ul className="interaction-ideas" data-testid="self-check">
              {card.key_ideas.map((idea) => (
                <li key={idea.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={ticked.has(idea.id)}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setTicked((current) => {
                          const next = new Set(current);
                          if (checked) next.add(idea.id);
                          else next.delete(idea.id);
                          return next;
                        });
                      }}
                    />{" "}
                    <span dir="auto">{idea.text}</span>
                  </label>
                </li>
              ))}
            </ul>
            <ModelAnswer text={card.model_answer} />
            <ActionFooter>
              <Button onClick={finish}>{t("interaction.done")}</Button>
            </ActionFooter>
          </>
        ) : (
          <>
            <ul className="interaction-ideas" data-testid="graded">
              {card.key_ideas.map((idea, i) => {
                const status = result.ideas[i].status;
                return (
                  <li key={idea.id} data-status={status}>
                    <span className="interaction-status">
                      {t(`interaction.idea.${status}`)}
                    </span>
                    <span dir="auto">{idea.text}</span>
                  </li>
                );
              })}
            </ul>
            {result.misconception && (
              <p className="interaction-warning">
                {t("interaction.misconception")}
              </p>
            )}
            <ModelAnswer text={card.model_answer} />
            <ActionFooter>
              <Button onClick={finish}>{t("interaction.continue")}</Button>
            </ActionFooter>
          </>
        )}
      </>
    </ModalDialog>
  );
}

function ModelAnswer({ text }: { text: string }) {
  const { t } = useUiPreferences();
  return (
    <div className="interaction-model">
      <h3>{t("interaction.model_answer")}</h3>
      <p dir="auto">{text}</p>
    </div>
  );
}
