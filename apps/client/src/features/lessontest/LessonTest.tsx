import { useHotkeys } from "../hotkeys/useHotkeys";
import { shortcutAria } from "../hotkeys/registry";
import { invalidateCourseProgress } from "../../lib/courseQueries";
import { useState, useEffect, useCallback, useId, useRef } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { triggerFeedbackCue } from "../design/feedback/feedbackBridge";
import { useShellSession } from "../shell/ShellSession";
import { version as appVersion } from "../../../package.json";
import { session as authSession, AuthError } from "../accounts/session";
import { track } from "../../lib/analytics";
import { RouteUnavailable } from "../shell/RouteBoundary";
import {
  useLessonTestTracerEnabled,
  useConfidenceTapEnabled,
} from "../../lib/features";
import { CharacterReaction } from "../characters/CharacterReaction";
import type { LessonCastSnapshot } from "../characters/types";
import { AppLink, navigateTo } from "../../lib/navigation";
import { TutorChat } from "../chat/TutorChat";
import { LessonFinish } from "./LessonFinish";
import { ConfidenceTap, type ConfidenceLevel } from "./ConfidenceTap";
import "../review/review.css";
import { Icon } from "../design/Icon";
import "./lessontest.css";
import { useUiPreferences } from "../design/localization/Preferences";
import {
  Mascot,
  emitMascotCue,
  useMascotAppearance,
} from "../../components/mascot";
import "./messages";

const SR_ONLY: React.CSSProperties = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
};
const reviewNoteId = "lt-review-note";

export interface QuestionItem {
  question_id: string;
  topic_id: string;
  variant_of?: string;
  is_variant?: boolean;
  /** "review": a non-gating question from an earlier Lesson. */
  kind?: "review";
  prompt: string;
  choices: string[];
}

export interface RecapSlide {
  slide_id: string;
  html: string;
  duration_ms: number;
  narration?: string;
  topic_ids: string[];
}

export interface AnswerResult {
  correct: boolean;
  answer_index?: number;
  explanation?: string;
  resolved_topics?: number;
  total_topics?: number;
  retry_queue_count?: number;
  passed: boolean;
  retry_variant?: QuestionItem;
  reaction?: unknown;
  offer_recap?: boolean;
  recap_slides?: RecapSlide[];
  offer_leave_resume?: boolean;
  next_lesson_id?: string;
  next_lesson_status?: string;
  required_credits?: number;
  available_credits?: number;
}

export interface QueuedOfflineAnswer {
  operation_key: string;
  question_id: string;
  choice_index: number;
  choice_text?: string;
  confidence?: ConfidenceLevel;
}

const queueStorageKey = (lessonId: string) =>
  `lessontest:sync-queue:${lessonId}`;

function isNetworkError(error: unknown): boolean {
  return (
    error instanceof Error &&
    !(error instanceof AuthError) &&
    /Failed to fetch|NetworkError|Network request failed|Load failed/i.test(
      error.message,
    )
  );
}

export function generateOperationKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return (
    "op-" +
    Math.random().toString(36).slice(2, 11) +
    "-" +
    Date.now().toString(36)
  );
}

export function getOfflineAnswers(lessonId: string): QueuedOfflineAnswer[] {
  try {
    const raw = localStorage.getItem(queueStorageKey(lessonId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineAnswer(
  lessonId: string,
  item: QueuedOfflineAnswer,
) {
  try {
    const k = queueStorageKey(lessonId);
    const existing = getOfflineAnswers(lessonId);
    if (!existing.some((e) => e.operation_key === item.operation_key)) {
      existing.push(item);
      localStorage.setItem(k, JSON.stringify(existing));
    }
  } catch {
    // ignore storage failures
  }
}

export function clearOfflineAnswers(lessonId: string) {
  try {
    localStorage.removeItem(queueStorageKey(lessonId));
  } catch {
    // ignore storage failures
  }
}

export interface LessonTestProps {
  lessonId: string;
  courseId?: string;
  title?: string;
  questions: QuestionItem[];
  resolvedTopics?: number;
  totalTopics?: number;
  minGap?: number;
  passed?: boolean;
  /** Lesson pinned Cast used for display-only reactions. */
  cast?: LessonCastSnapshot;
  onPass: () => void;
  onExit?: () => void;
  onAnswer?: (
    questionId: string,
    choiceIndex: number,
    operationKey?: string,
    confidence?: ConfidenceLevel,
  ) => Promise<AnswerResult>;
}

export function LessonTest({
  lessonId,
  courseId,
  title = "Lesson test",
  questions: initialQuestions,
  resolvedTopics: initialResolvedTopics,
  totalTopics: initialTotalTopics,
  minGap = 2,
  passed = false,
  cast,
  onPass,
  onExit,
  onAnswer,
}: LessonTestProps) {
  const session = useShellSession();
  const { t } = useUiPreferences();
  const noAnswerId = useId();
  const effectiveCourseId = courseId || session.courseId() || "astronomy";
  const effectiveLessonId = lessonId || "sky";

  const defaultTotalTopics =
    initialTotalTopics ??
    (new Set(
      initialQuestions
        .filter((q) => q.kind !== "review")
        .map((q) => q.topic_id || q.question_id),
    ).size ||
      1);

  const [queue, setQueue] = useState<QuestionItem[]>(initialQuestions);
  const [queueIndex, setQueueIndex] = useState(0);
  const [selectedChoice, setSelectedChoice] = useState<number | null>(null);
  const [confidence, setConfidence] = useState<ConfidenceLevel>("none");
  const [submittedConfidence, setSubmittedConfidence] =
    useState<ConfidenceLevel>("none");
  const confidenceTapEnabled = useConfidenceTapEnabled();
  const [feedback, setFeedback] = useState<AnswerResult | null>(null);
  const [pendingOffline, setPendingOffline] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const appearance = useMascotAppearance();
  const [finished, setFinished] = useState(passed);
  const [resolvedTopics, setResolvedTopics] = useState(
    initialResolvedTopics ?? 0,
  );
  const [totalTopics, setTotalTopics] = useState(defaultTotalTopics);
  const [retryQueueCount, setRetryQueueCount] = useState(
    () => initialQuestions.filter((q) => q.is_variant || !!q.variant_of).length,
  );
  const [showRecap, setShowRecap] = useState(false);
  const [offlineAnswerCount, setOfflineAnswerCount] = useState(
    () => getOfflineAnswers(effectiveLessonId).length,
  );
  const [waitingToSync, setWaitingToSync] = useState(
    () => getOfflineAnswers(effectiveLessonId).length > 0,
  );

  const currentQuestion = queue[queueIndex];

  const applyResult = useCallback(
    (result: AnswerResult, questionId: string) => {
      if (typeof result.total_topics === "number")
        setTotalTopics(result.total_topics);
      if (typeof result.resolved_topics === "number")
        setResolvedTopics(result.resolved_topics);
      if (typeof result.retry_queue_count === "number")
        setRetryQueueCount(result.retry_queue_count);
      if (result.retry_variant) {
        const variant = result.retry_variant;
        setQueue((prev) => {
          if (prev.some((q) => q.question_id === variant.question_id))
            return prev;
          const sourceIndex = prev.findIndex(
            (q) => q.question_id === questionId,
          );
          const target = Math.min(
            prev.length,
            Math.max(queueIndex, sourceIndex + 1) + minGap,
          );
          const next = [...prev];
          next.splice(target, 0, variant);
          return next;
        });
      }
    },
    [minGap, queueIndex],
  );

  const handleReplaySync = useCallback(async () => {
    if (isSubmitting || !onAnswer) return;
    const queued = getOfflineAnswers(effectiveLessonId);
    if (queued.length === 0) return;
    setIsSubmitting(true);
    setSubmissionError(null);
    try {
      for (const item of queued) {
        const result =
          onAnswer.length >= 4
            ? await onAnswer(
                item.question_id,
                item.choice_index,
                item.operation_key,
                item.confidence ?? "none",
              )
            : onAnswer.length >= 3
              ? await onAnswer(
                  item.question_id,
                  item.choice_index,
                  item.operation_key,
                )
              : await onAnswer(item.question_id, item.choice_index);
        applyResult(result, item.question_id);
        // Remove only acknowledged operations so a partial replay is resumable.
        const remaining = getOfflineAnswers(effectiveLessonId).filter(
          (q) => q.operation_key !== item.operation_key,
        );
        localStorage.setItem(
          queueStorageKey(effectiveLessonId),
          JSON.stringify(remaining),
        );
        setOfflineAnswerCount(remaining.length);
        setWaitingToSync(false);
        setPendingOffline(false);
        if (currentQuestion?.question_id === item.question_id)
          setFeedback(result);
        if (result.passed) {
          setFeedback(result);
          setFinished(true);
          invalidateCourseProgress();
          emitMascotCue("celebrate");
          onPass();
          break;
        }
      }
    } catch (err) {
      if (!isNetworkError(err)) {
        setWaitingToSync(false);
        setSubmissionError(
          err instanceof Error ? err.message : "Could not sync answer",
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [
    isSubmitting,
    onAnswer,
    effectiveLessonId,
    onPass,
    applyResult,
    currentQuestion,
  ]);

  useEffect(() => {
    window.addEventListener("online", handleReplaySync);
    return () => window.removeEventListener("online", handleReplaySync);
  }, [handleReplaySync]);

  useEffect(() => {
    if (
      currentQuestion &&
      (currentQuestion.is_variant || Boolean(currentQuestion.variant_of))
    ) {
      track("ui_test_retry_presented", {
        lesson_id: effectiveLessonId,
        topic_id: currentQuestion.topic_id,
      });
    }
  }, [currentQuestion, effectiveLessonId]);

  const handleSelectChoice = useCallback(
    (idx: number) => {
      if (feedback !== null || pendingOffline) return;
      setSubmissionError(null);
      setSelectedChoice(idx);
    },
    [feedback, pendingOffline],
  );

  const handleCheck = useCallback(async () => {
    if (
      selectedChoice === null ||
      !currentQuestion ||
      isSubmitting ||
      pendingOffline
    )
      return;

    setIsSubmitting(true);
    setSubmissionError(null);
    const opKey = generateOperationKey();
    const level: ConfidenceLevel = confidenceTapEnabled ? confidence : "none";
    try {
      if (onAnswer) {
        try {
          const result =
            onAnswer.length >= 4
              ? await onAnswer(
                  currentQuestion.question_id,
                  selectedChoice,
                  opKey,
                  level,
                )
              : onAnswer.length >= 3
                ? await onAnswer(
                    currentQuestion.question_id,
                    selectedChoice,
                    opKey,
                  )
                : await onAnswer(currentQuestion.question_id, selectedChoice);
          setSubmittedConfidence(level);
          setFeedback(result);
          if (!result.correct) {
            triggerFeedbackCue("correction");
          }
          applyResult(result, currentQuestion.question_id);
        } catch (err) {
          if (!isNetworkError(err)) throw err;
          enqueueOfflineAnswer(effectiveLessonId, {
            operation_key: opKey,
            question_id: currentQuestion.question_id,
            choice_index: selectedChoice,
            confidence: level,
          });
          setOfflineAnswerCount(getOfflineAnswers(effectiveLessonId).length);
          if (queueIndex + 1 >= queue.length) {
            setSelectedChoice(null);
            setWaitingToSync(true);
          } else setPendingOffline(true);
        }
      } else {
        // Fallback local grading if onAnswer not provided
        if (currentQuestion.kind !== "review")
          setResolvedTopics((prev) => Math.min(prev + 1, totalTopics));
        setFeedback({
          correct: true,
          passed: queueIndex + 1 >= queue.length,
        });
      }
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : "Couldn't prepare the retry question";
      setSubmissionError(msg);
    } finally {
      setIsSubmitting(false);
    }
  }, [
    selectedChoice,
    confidence,
    confidenceTapEnabled,
    currentQuestion,
    isSubmitting,
    onAnswer,
    queueIndex,
    queue.length,
    totalTopics,
    effectiveLessonId,
    applyResult,
    pendingOffline,
  ]);

  const handleContinue = useCallback(() => {
    if (pendingOffline) {
      setPendingOffline(false);
      setSelectedChoice(null);
      setConfidence("none");
      setSubmittedConfidence("none");
      setQueueIndex((prev) => prev + 1);
      return;
    }
    if (!feedback) return;

    if (feedback.passed) {
      setFinished(true);
      triggerFeedbackCue("completion");
      invalidateCourseProgress();
      emitMascotCue("celebrate");
      onPass();
      return;
    }

    setFeedback(null);
    setSelectedChoice(null);
    setConfidence("none");
    setSubmittedConfidence("none");
    setShowRecap(false);
    setQueueIndex((prev) => prev + 1);
  }, [feedback, onPass, pendingOffline]);

  // Submitting unmounts Check and locks the radios, so hand focus to Continue;
  // moving to the next question hands it to that question's heading.
  const continueRef = useRef<HTMLButtonElement>(null);
  const questionRef = useRef<HTMLHeadingElement>(null);
  const firstQuestion = useRef(true);
  useEffect(() => {
    if (feedback || pendingOffline) continueRef.current?.focus();
  }, [feedback, pendingOffline]);
  useEffect(() => {
    if (firstQuestion.current) {
      firstQuestion.current = false;
      return;
    }
    questionRef.current?.focus();
  }, [queueIndex]);

  useHotkeys({
    scope: "lesson_test",
    surface: "lesson_test",
    handlers: {
      lesson_test_select: (event) => {
        const index = Number(event.key) - 1;
        if (
          finished ||
          waitingToSync ||
          (event.target instanceof Element &&
            event.target.closest("[data-assessment-tutor]")) ||
          showRecap ||
          feedback ||
          pendingOffline ||
          !currentQuestion ||
          index >= currentQuestion.choices.length
        )
          return false;
        handleSelectChoice(index);
      },
      lesson_test_submit: (event) => {
        if (
          finished ||
          waitingToSync ||
          (event.target instanceof Element &&
            event.target.closest("[data-assessment-tutor], a, button"))
        )
          return false;
        if (showRecap) setShowRecap(false);
        if (showRecap || feedback || pendingOffline) {
          handleContinue();
        } else if (selectedChoice !== null && !isSubmitting) {
          handleCheck();
        } else {
          return false;
        }
      },
    },
  });

  if (waitingToSync) {
    return (
      <div className="finish-screen waiting-to-sync lt-root lt-finish">
        <Mascot
          state="sleepy"
          size={120}
          appearance={appearance}
          offline
          labelled
        />

        <h1 className="lt-finish-title">Waiting to sync</h1>
        <p className="lt-finish-body">
          Your answers are saved. We'll verify your answers when you're back
          online before continuing the test.
        </p>

        <div className="ban warn" role="status">
          <Icon name="warning" />
          <div>
            <b>Offline</b>
            <p>
              Saved lessons are still available. Progress will sync when
              reconnected.
            </p>
          </div>
        </div>

        <div className="lt-sync-actions">
          <button
            type="button"
            className="btn test-wide-action"
            disabled={isSubmitting}
            onClick={handleReplaySync}
          >
            {isSubmitting ? "Syncing..." : "Sync answers"}
          </button>
          <button
            type="button"
            className="btn sec test-wide-action"
            onClick={() => {
              if (onExit) onExit();
              else navigateTo(`/course/${effectiveCourseId}`);
            }}
          >
            {t("lt.back_path")}
          </button>
        </div>
      </div>
    );
  }

  if (finished) {
    return (
      <LessonFinish
        lessonId={effectiveLessonId}
        courseId={effectiveCourseId}
        teachBack={Boolean(courseId)}
        review={passed}
        topics={{
          resolved: feedback?.passed ? totalTopics : resolvedTopics,
          total: totalTopics,
        }}
        next={{
          id: feedback?.next_lesson_id,
          status: feedback?.next_lesson_status,
          requiredCredits: feedback?.required_credits,
          availableCredits: feedback?.available_credits,
        }}
        cast={cast}
        appearance={appearance}
      />
    );
  }

  if (!currentQuestion) {
    return (
      <div className="lt-root lt-shell">
        <p>Loading questions…</p>
      </div>
    );
  }

  const isVariant =
    currentQuestion.is_variant || Boolean(currentQuestion.variant_of);
  const answerSettled = feedback !== null;
  const surprise =
    feedback !== null && !feedback.correct && submittedConfidence === "sure";

  return (
    <div
      className="lesson-test lt-root lt-shell"
      data-lesson-id={effectiveLessonId}
    >
      <header className="lt-header">
        <AppLink
          href={`/course/${effectiveCourseId}`}
          className="shell-link lt-exit"
          onClick={(e) => {
            if (onExit) {
              e.preventDefault();
              onExit();
            }
          }}
        >
          Exit test
        </AppLink>
        <h1 className="lt-title">{title}</h1>
      </header>

      <div
        className="lt-progress"
        role="progressbar"
        aria-label="Test progress"
        aria-valuemin={0}
        aria-valuemax={totalTopics}
        aria-valuenow={resolvedTopics}
      >
        <div
          className="lt-progress-fill"
          style={{
            inlineSize: `${totalTopics > 0 ? (resolvedTopics / totalTopics) * 100 : 0}%`,
          }}
        />
      </div>

      <div className="lt-meta">
        <span>
          {t("lt.question_of", {
            n: queueIndex + 1,
            total: queue.length,
          })}
        </span>
        {retryQueueCount > 0 && (
          <span className="lt-retry-note">
            <Icon name="info" />
            {t("lt.retry_note")}
          </span>
        )}
      </div>

      {offlineAnswerCount > 0 && (
        <div className="ban warn lt-notice" role="status">
          <Icon name="warning" />
          <div className="lt-notice-body">
            <b>Offline variant</b>
            <p>
              {offlineAnswerCount}{" "}
              {offlineAnswerCount === 1 ? "answer is" : "answers are"} waiting
              to be checked. You'll see results and XP when you reconnect.
            </p>
          </div>
        </div>
      )}

      {showRecap &&
      feedback?.recap_slides &&
      feedback.recap_slides.length > 0 ? (
        <main>
          <h2 className="lt-recap-title">Topic recap</h2>
          <div className="lt-recap recap-slides">
            {feedback.recap_slides.map((s, idx) => (
              <div key={s.slide_id || idx} className="lt-recap-slide">
                {s.html ? (
                  <div dangerouslySetInnerHTML={{ __html: s.html }} />
                ) : (
                  <p>{s.narration}</p>
                )}
                {s.narration && (!s.html || !s.html.includes(s.narration)) && (
                  <p className="lt-recap-narration">{s.narration}</p>
                )}
              </div>
            ))}
          </div>
        </main>
      ) : (
        <main>
          {currentQuestion.kind === "review" && (
            <div className="lt-review-row">
              <span className="lt-review-tag" data-review-label>
                <Icon name="hourglass" />
                {t("lt.review_label")}
              </span>
              <span id={`${reviewNoteId}`} className="lt-review-note">
                {t("lt.review_note")}
              </span>
            </div>
          )}
          {isVariant && (
            <div>
              <span className="lt-variant rv">
                Retry variant · Same idea, fresh wording
              </span>
            </div>
          )}

          <h2
            ref={questionRef}
            tabIndex={-1}
            aria-describedby={
              currentQuestion.kind === "review" ? reviewNoteId : undefined
            }
            className={`lt-question${courseId && !feedback && !pendingOffline ? " has-tutor" : ""}`}
          >
            {currentQuestion.prompt}
          </h2>
          {courseId && !feedback && !pendingOffline && (
            <div data-assessment-tutor>
              <TutorChat
                key={currentQuestion.question_id}
                courseId={courseId}
                lesson={{
                  lesson_id: effectiveLessonId,
                  slide_index: 0,
                  question_id: currentQuestion.question_id,
                }}
              />
            </div>
          )}

          <fieldset className="lt-choices">
            <legend style={SR_ONLY}>Question choices</legend>
            {currentQuestion.choices.map((choice, idx) => {
              const isSelected = selectedChoice === idx;
              const isWrong = feedback && !feedback.correct && isSelected;
              const isGood = feedback && feedback.correct && isSelected;
              const isAnswer =
                feedback !== null &&
                !feedback.correct &&
                feedback.answer_index === idx;
              const state =
                isGood || isAnswer
                  ? "correct"
                  : isWrong
                    ? "wrong"
                    : isSelected
                      ? "selected"
                      : undefined;
              const tag = isAnswer
                ? { icon: "check" as const, text: t("lt.tag_correct") }
                : isWrong
                  ? { icon: "close" as const, text: t("lt.tag_yours") }
                  : isGood
                    ? { icon: "check" as const, text: "" }
                    : null;

              return (
                <label
                  key={choice}
                  className="lt-choice"
                  data-state={state}
                  data-locked={answerSettled || undefined}
                  onClick={() => handleSelectChoice(idx)}
                >
                  <input
                    type="radio"
                    aria-keyshortcuts={
                      shortcutAria("lesson_test_select")?.split(" ")[idx]
                    }
                    name="choice"
                    value={choice}
                    checked={isSelected}
                    disabled={feedback !== null || pendingOffline}
                    onChange={() => handleSelectChoice(idx)}
                    aria-label={choice}
                  />
                  <span className="lt-choice-key">{idx + 1}</span>
                  <span className="lt-choice-text">{choice}</span>
                  {tag && (
                    <span className="lt-choice-tag">
                      <Icon name={tag.icon} />
                      {tag.text}
                    </span>
                  )}
                </label>
              );
            })}
          </fieldset>
          {confidenceTapEnabled && !feedback && !pendingOffline && (
            <ConfidenceTap
              value={confidence}
              onChange={setConfidence}
              disabled={isSubmitting}
            />
          )}
        </main>
      )}

      <footer className="lt-footer">
        {/* Always mounted so screen readers hear the verdict; it holds text only, never controls. */}
        <div
          className={`lt-feedback${surprise ? " surprise-feedback" : ""}`}
          data-feedback={
            feedback && !showRecap
              ? surprise
                ? "surprise"
                : feedback.correct
                  ? "success"
                  : "danger"
              : undefined
          }
        >
          <div className="lt-feedback-main">
            <div
              role="status"
              aria-live="polite"
              className="lt-verdict"
              data-surprise={surprise ? "true" : undefined}
            >
              {feedback && !showRecap && (
                <>
                  {surprise && (
                    <span className="surprise-badge">
                      {t("confidence.surprise")}
                    </span>
                  )}
                  <div className="lt-feedback-head">
                    <Icon name={feedback.correct ? "check" : "warning"} />
                    <span>
                      {feedback.correct ? t("lt.right") : t("lt.wrong")}
                    </span>
                  </div>
                  {currentQuestion.kind === "review" && !feedback.correct && (
                    <p data-review-no-effect>{t("lt.review_no_effect")}</p>
                  )}
                  {feedback.explanation && (
                    <p>
                      {feedback.correct
                        ? feedback.explanation.replace(/^Correct!?\s*/i, "")
                        : feedback.explanation}
                    </p>
                  )}
                </>
              )}
            </div>
            {feedback && !showRecap && (
              <>
                {feedback.offer_recap &&
                  feedback.recap_slides &&
                  feedback.recap_slides.length > 0 && (
                    <button
                      type="button"
                      className="btn sec test-wide-action"
                      onClick={() => {
                        setShowRecap(true);
                        track("lesson_test_recap_shown", {
                          lesson_id: effectiveLessonId,
                          topic_id: currentQuestion.topic_id,
                        });
                      }}
                    >
                      Review topic recap
                    </button>
                  )}
                {feedback.offer_leave_resume && (
                  <button
                    type="button"
                    className="btn sec test-wide-action"
                    onClick={() => {
                      if (onExit) onExit();
                    }}
                  >
                    Leave and resume later
                  </button>
                )}
              </>
            )}
          </div>
          {feedback && !showRecap && (
            <div className="lt-feedback-buo">
              <CharacterReaction
                reaction={feedback.reaction}
                cast={cast}
                resultKey={`${effectiveLessonId}:${currentQuestion?.question_id}`}
                neutralArt={
                  <Mascot
                    state={feedback.correct ? "happy" : "idle"}
                    size={56}
                    appearance={appearance}
                  />
                }
              />
            </div>
          )}
        </div>
        {showRecap ? (
          <button
            type="button"
            className="btn test-wide-action"
            onClick={() => {
              setShowRecap(false);
              handleContinue();
            }}
          >
            Return to test
          </button>
        ) : (
          <>
            {submissionError ? (
              <div role="alert" className="ban bad lt-notice">
                <Icon name="error" />
                <div className="lt-notice-body">
                  <b>Couldn't prepare the retry question</b>
                  <p>{submissionError}</p>
                  <p>
                    Your progress and queue are saved. No credits are charged
                    for retries.
                  </p>
                  <div className="lt-actions-row">
                    <button
                      type="button"
                      className="btn primary"
                      aria-keyshortcuts={shortcutAria("lesson_test_submit")}
                      onClick={handleCheck}
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      className="btn sec"
                      onClick={() => {
                        if (onExit) onExit();
                      }}
                    >
                      Return to lesson
                    </button>
                  </div>
                </div>
              </div>
            ) : pendingOffline ? (
              <button
                type="button"
                ref={continueRef}
                className="btn primary test-wide-action"
                aria-keyshortcuts={shortcutAria("lesson_test_submit")}
                onClick={handleContinue}
              >
                {t("lt.continue")}
              </button>
            ) : feedback === null ? (
              <div className="lt-footer-stack">
                {isSubmitting && (
                  <div role="status" className="lt-working">
                    <b>Preparing a fresh question…</b> Writing a new version of
                    the idea.
                  </div>
                )}
                <button
                  type="button"
                  className="btn primary test-wide-action"
                  disabled={selectedChoice === null || isSubmitting}
                  data-unavailable={selectedChoice === null || undefined}
                  aria-describedby={
                    selectedChoice === null ? noAnswerId : undefined
                  }
                  aria-busy={isSubmitting || undefined}
                  aria-keyshortcuts={shortcutAria("lesson_test_submit")}
                  onClick={handleCheck}
                >
                  Check
                </button>
                {selectedChoice === null && (
                  <span id={noAnswerId} className="test-unavailable-reason">
                    Select an answer to check it
                  </span>
                )}
              </div>
            ) : (
              <button
                type="button"
                ref={continueRef}
                className="btn test-wide-action"
                aria-keyshortcuts={shortcutAria("lesson_test_submit")}
                onClick={handleContinue}
              >
                {t("lt.continue")}
              </button>
            )}
          </>
        )}
      </footer>
    </div>
  );
}

export function LessonTestRoute() {
  const { lessonId } = useParams({ from: "/lesson/$lessonId/test" });
  const navigate = useNavigate();
  const session = useShellSession();
  const tracerEnabled = useLessonTestTracerEnabled();
  const [courseId, setCourseId] = useState<string | undefined>(undefined);
  const [questions, setQuestions] = useState<QuestionItem[]>([]);
  const [totalTopics, setTotalTopics] = useState<number | undefined>(undefined);
  const [resolvedTopics, setResolvedTopics] = useState<number | undefined>(
    undefined,
  );
  const [minGap, setMinGap] = useState(2);
  const [passed, setPassed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cast, setCast] = useState<LessonCastSnapshot | undefined>();

  // Pinned Cast for display-only reactions; failure leaves the neutral default.
  useEffect(() => {
    if (!tracerEnabled) return;
    authSession
      .request<{ cast?: LessonCastSnapshot }>(
        `/v1/lessons/${lessonId}/manifest`,
      )
      .then((m) => setCast(m.cast))
      .catch(() => setCast(undefined));
  }, [lessonId, tracerEnabled]);

  useEffect(() => {
    if (!tracerEnabled) return;
    authSession
      .request<{
        course_id?: string;
        questions: QuestionItem[];
        total_topics?: number;
        resolved_topics?: number;
        min_gap?: number;
        passed?: boolean;
      }>(`/v1/lessons/${lessonId}/test`, "GET", undefined, {
        "X-App-Version": appVersion,
      })
      .then((data) => {
        if (data.course_id) {
          setCourseId(data.course_id);
        }
        setQuestions(data.questions || []);
        setPassed(data.passed === true);
        if (typeof data.total_topics === "number") {
          setTotalTopics(data.total_topics);
        }
        if (typeof data.resolved_topics === "number") {
          setResolvedTopics(data.resolved_topics);
        }
        if (typeof data.min_gap === "number") {
          setMinGap(data.min_gap);
        }
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message || "Failed to load lesson test");
        setLoading(false);
      });
  }, [lessonId, tracerEnabled]);

  const handleAnswer = async (
    questionId: string,
    choiceIndex: number,
    operationKey: string | undefined,
    confidence: ConfidenceLevel | undefined,
  ) => {
    const opKey = operationKey || generateOperationKey();
    const res = await authSession.request<AnswerResult>(
      `/v1/lessons/${lessonId}/test/answer`,
      "POST",
      {
        question_id: questionId,
        choice_index: choiceIndex,
        confidence: confidence ?? "none",
        operation_key: opKey,
      },
      { "X-App-Version": appVersion },
    );
    return res;
  };

  const handlePass = () => {
    // Completion analytics are owned by the committing API transaction.
  };

  if (!tracerEnabled) {
    return <RouteUnavailable />;
  }

  if (loading) {
    return (
      <p role="status" style={{ padding: "32px", textAlign: "center" }}>
        Loading test questions…
      </p>
    );
  }

  const effectiveCourseId = courseId || session.courseId() || "astronomy";

  if (error) {
    return (
      <div style={{ padding: "32px", textAlign: "center" }}>
        <p>{error}</p>
        <Link to="/course/$courseId" params={{ courseId: effectiveCourseId }}>
          Exit test
        </Link>
      </div>
    );
  }

  return (
    <LessonTest
      key={`${lessonId}:${questions.map((q) => q.question_id).join(",")}`}
      lessonId={lessonId}
      courseId={effectiveCourseId}
      questions={questions}
      totalTopics={totalTopics}
      resolvedTopics={resolvedTopics}
      minGap={minGap}
      passed={passed}
      cast={cast}
      onAnswer={handleAnswer}
      onPass={handlePass}
      onExit={() =>
        navigate({
          to: "/course/$courseId",
          params: { courseId: effectiveCourseId },
        })
      }
    />
  );
}
