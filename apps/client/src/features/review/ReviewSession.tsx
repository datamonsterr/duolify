import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AppLink } from "../../lib/navigation";
import {
  useConfidenceTapEnabled,
  useRetentionReviewFlag,
} from "../../lib/features";
import { session } from "../accounts/session";
import { CharacterReaction } from "../characters/CharacterReaction";
import { TutorChat } from "../chat/TutorChat";
import { triggerFeedbackCue } from "../design/feedback/feedbackBridge";
import { useUiPreferences } from "../design/localization/Preferences";
import {
  ConfidenceTap,
  type ConfidenceLevel,
} from "../lessontest/ConfidenceTap";
import { generateOperationKey } from "../lessontest/LessonTest";
import { RouteUnavailable } from "../shell/RouteBoundary";
import {
  Mascot,
  emitMascotCue,
  useMascotAppearance,
} from "../../components/mascot";
import "../design/chat/guided-chat.css";
import "./review.css";

interface ReviewQuestion {
  question_id: string;
  course_id: string;
  course_title: string;
  lesson_id: string;
  lesson_title: string;
  topic_id: string;
  prompt: string;
  choices: string[];
}

interface ReviewSessionStart {
  session_id: string | null;
  due_count: number;
  total: number;
  answered: number;
  correct: number;
  completed: boolean;
  questions: ReviewQuestion[];
}

interface ReviewAnswerResult {
  correct: boolean;
  answer_index?: number;
  explanation?: string;
  answered: number;
  correct_count: number;
  total: number;
  completed: boolean;
  streak_counted: boolean;
  reaction?: unknown;
}

export function ReviewSession() {
  const { enabled, resolved } = useRetentionReviewFlag();
  const confidenceEnabled = useConfidenceTapEnabled();
  const { t } = useUiPreferences();
  const queryClient = useQueryClient();
  const appearance = useMascotAppearance();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<ReviewQuestion[]>([]);
  const [index, setIndex] = useState(0);
  const [total, setTotal] = useState(0);
  const [answeredCount, setAnsweredCount] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [selectedChoice, setSelectedChoice] = useState<number | null>(null);
  const [confidence, setConfidence] = useState<ConfidenceLevel>("none");
  const [submittedConfidence, setSubmittedConfidence] =
    useState<ConfidenceLevel>("none");
  const [feedback, setFeedback] = useState<ReviewAnswerResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(false);
  const [finished, setFinished] = useState(false);
  const [streakCounted, setStreakCounted] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    session
      .request<ReviewSessionStart>("/v1/review/sessions", "POST")
      .then((res) => {
        if (!active) return;
        setSessionId(res.session_id);
        setQuestions(res.questions ?? []);
        setTotal(res.total ?? (res.questions?.length || 0));
        setAnsweredCount(res.answered ?? 0);
        setCorrectCount(res.correct ?? 0);
        setFinished(res.completed === true);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoadError(true);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [enabled]);

  if (!resolved) {
    return (
      <p role="status" aria-busy="true" className="review-complete">
        {t("daily_review.loading")}
      </p>
    );
  }

  if (!enabled) {
    return <RouteUnavailable />;
  }

  if (loading) {
    return (
      <p role="status" aria-busy="true" className="review-complete">
        {t("daily_review.loading")}
      </p>
    );
  }

  if (loadError) {
    return (
      <div className="review-complete">
        <p role="alert" className="review-error">
          {t("daily_review.error")}
        </p>
        <AppLink href="/" className="btn">
          {t("daily_review.back_home")}
        </AppLink>
      </div>
    );
  }

  if (finished) {
    return (
      <div className="review-complete">
        <Mascot state="celebrate" size={140} appearance={appearance} labelled />
        <h1>{t("daily_review.complete_title")}</h1>
        <p>
          {t("daily_review.complete_summary", {
            correct: correctCount,
            answered: answeredCount,
          })}
        </p>
        {streakCounted && (
          <p className="review-context-chip">
            {t("daily_review.streak_counted")}
          </p>
        )}
        <AppLink href="/" className="btn">
          {t("daily_review.back_home")}
        </AppLink>
      </div>
    );
  }

  const currentQuestion = questions[index];
  if (!sessionId || !currentQuestion) {
    return (
      <div className="review-complete">
        <h1>{t("daily_review.empty_title")}</h1>
        <p>{t("daily_review.empty_body")}</p>
        <AppLink href="/" className="btn">
          {t("daily_review.back_home")}
        </AppLink>
      </div>
    );
  }

  const invalidateProgress = () => {
    void queryClient.invalidateQueries({ queryKey: ["review-due"] });
    void queryClient.invalidateQueries({ queryKey: ["streak"] });
    void queryClient.invalidateQueries({ queryKey: ["gamification"] });
  };

  const handleCheck = async () => {
    if (selectedChoice === null || submitting || feedback) return;
    setSubmitting(true);
    setSubmitError(false);
    try {
      const level = confidenceEnabled ? confidence : "none";
      const result = await session.request<ReviewAnswerResult>(
        `/v1/review/sessions/${encodeURIComponent(sessionId)}/answer`,
        "POST",
        {
          question_id: currentQuestion.question_id,
          choice_index: selectedChoice,
          confidence: level,
          operation_key: generateOperationKey(),
        },
      );
      setSubmittedConfidence(level);
      setFeedback(result);
      setAnsweredCount(result.answered);
      setCorrectCount(result.correct_count);
      setStreakCounted(result.streak_counted);
      if (!result.correct) {
        triggerFeedbackCue("correction");
      }
      if (result.completed) {
        invalidateProgress();
      }
    } catch {
      setSubmitError(true);
    } finally {
      setSubmitting(false);
    }
  };

  const handleContinue = () => {
    if (!feedback) return;
    if (feedback.completed || index + 1 >= questions.length) {
      setFinished(true);
      triggerFeedbackCue("completion");
      emitMascotCue("celebrate");
      invalidateProgress();
      return;
    }
    setFeedback(null);
    setSelectedChoice(null);
    setConfidence("none");
    setSubmittedConfidence("none");
    setIndex((prev) => prev + 1);
  };

  const handleFinishEarly = async () => {
    if (submitting || answeredCount < 5) return;
    setSubmitting(true);
    setSubmitError(false);
    try {
      const res = await session.request<ReviewAnswerResult>(
        `/v1/review/sessions/${encodeURIComponent(sessionId)}/complete`,
        "POST",
      );
      setAnsweredCount(res.answered);
      setCorrectCount(res.correct_count);
      setStreakCounted(res.streak_counted);
      setFinished(true);
      triggerFeedbackCue("completion");
      emitMascotCue("celebrate");
      invalidateProgress();
    } catch {
      setSubmitError(true);
    } finally {
      setSubmitting(false);
    }
  };

  const isSurprise =
    feedback !== null && !feedback.correct && submittedConfidence === "sure";

  return (
    <div className="review-shell">
      <header className="review-header">
        <AppLink href="/" className="shell-link">
          {t("daily_review.exit")}
        </AppLink>
        <h1>{t("daily_review.title")}</h1>
      </header>

      <div
        className="review-progress"
        role="progressbar"
        aria-label={t("daily_review.title")}
        aria-valuemin={0}
        aria-valuemax={Math.max(total, 1)}
        aria-valuenow={answeredCount}
        aria-valuetext={t("daily_review.progress", {
          answered: answeredCount,
          total,
        })}
      >
        <div
          className="review-progress-fill"
          style={{
            width: `${total > 0 ? (answeredCount / total) * 100 : 0}%`,
          }}
        />
      </div>

      <div className="review-meta-row">
        <span className="review-context-chip">
          {t("daily_review.progress", { answered: answeredCount, total })}
        </span>
        <span className="review-context-chip">
          {currentQuestion.course_title} · {currentQuestion.lesson_title}
        </span>
      </div>

      <div className="review-body">
        <h2>{currentQuestion.prompt}</h2>
        {!feedback && (
          <div data-assessment-tutor>
            <TutorChat
              key={currentQuestion.question_id}
              courseId={currentQuestion.course_id}
              lesson={{
                lesson_id: currentQuestion.lesson_id,
                slide_index: 0,
                question_id: currentQuestion.question_id,
              }}
            />
          </div>
        )}

        <fieldset className="review-choices">
          <legend className="guided-sr-only">{currentQuestion.prompt}</legend>
          {currentQuestion.choices.map((choice, idx) => {
            const isSelected = selectedChoice === idx;
            const isGood = feedback !== null && feedback.correct && isSelected;
            const isWrong =
              feedback !== null && !feedback.correct && isSelected;
            const cls = [
              "review-choice",
              isSelected ? "selected" : "",
              isGood ? "good" : "",
              isWrong ? "wrong" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <label key={`${idx}-${choice}`} className={cls}>
                <input
                  type="radio"
                  name="review-choice"
                  value={choice}
                  checked={isSelected}
                  disabled={feedback !== null}
                  onChange={() => setSelectedChoice(idx)}
                  aria-label={choice}
                />
                <span className="review-choice-num">{idx + 1}</span>
                <span>{choice}</span>
              </label>
            );
          })}
        </fieldset>

        {confidenceEnabled && !feedback && (
          <ConfidenceTap
            value={confidence}
            onChange={setConfidence}
            disabled={submitting}
          />
        )}
      </div>

      <footer className="review-footer">
        {feedback && (
          <div
            role="status"
            data-surprise={isSurprise ? "true" : undefined}
            className={`review-feedback ${
              isSurprise
                ? "surprise-feedback"
                : feedback.correct
                  ? "good"
                  : "bad"
            }`}
          >
            <CharacterReaction
              reaction={feedback.reaction}
              resultKey={`review:${currentQuestion.question_id}`}
            />
            {isSurprise && (
              <span className="surprise-badge">{t("confidence.surprise")}</span>
            )}
            <div>
              <strong>
                {t(
                  feedback.correct
                    ? "daily_review.correct"
                    : "daily_review.wrong",
                )}
              </strong>
            </div>
            {feedback.explanation && <p>{feedback.explanation}</p>}
          </div>
        )}

        {submitError && (
          <p role="alert" className="review-error">
            {t("daily_review.answer_error")}
          </p>
        )}

        {feedback === null ? (
          <>
            <button
              type="button"
              className="btn"
              disabled={selectedChoice === null || submitting}
              onClick={handleCheck}
            >
              {submitError ? t("daily_review.retry") : t("daily_review.check")}
            </button>
            {answeredCount >= 5 && (
              <button
                type="button"
                className="btn sec"
                disabled={submitting}
                onClick={handleFinishEarly}
              >
                {t("daily_review.finish")}
              </button>
            )}
          </>
        ) : (
          <button type="button" className="btn" onClick={handleContinue}>
            {t("daily_review.continue")}
          </button>
        )}
      </footer>
    </div>
  );
}
