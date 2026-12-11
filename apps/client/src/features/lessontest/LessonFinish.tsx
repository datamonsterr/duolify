import { useEffect, useRef, useState, type ReactNode } from "react";
import { DailyGoal } from "../gamification/DailyGoal";
import { session } from "../accounts/session";
import { Icon } from "../design/Icon";
import { StatIcon } from "../design/StatIcon";
import { StatTile } from "../design/StatTile";
import { useUiPreferences } from "../design/localization/Preferences";
import { AppLink, navigateTo } from "../../lib/navigation";
import { Mascot, type MascotAppearance } from "../../components/mascot";
import { markPathCompletion } from "../path/completionMotion";
import { TeachBack } from "./TeachBack";
import type { LessonCastSnapshot } from "../characters/types";
import "./messages";

export interface FinishNextLesson {
  id?: string;
  status?: string;
  requiredCredits?: number;
  availableCredits?: number;
}

type Award = { xp: number; perfect: boolean };

/** XP the server awarded for this lesson. Only a server-verified pass has any. */
function useAward(lessonId: string, enabled: boolean) {
  const [award, setAward] = useState<Award>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    session
      .request<Award>(`/v1/gamification/lessons/${lessonId}`)
      .then((data) => {
        if (!active) return;
        setAward(data);
        setFailed(false);
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [lessonId, enabled, revision]);
  return { award, failed, retry: () => setRevision((n) => n + 1) };
}

/** The CSS animation supplies the easing and elapsed fraction for the localized count. */
function EarnedXp({ xp }: { xp: number }) {
  const { t, reducedMotion } = useUiPreferences();
  const label = t("lt.xp_value", { xp });
  const ref = useRef<HTMLSpanElement>(null);
  const [displayed, setDisplayed] = useState(0);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (reducedMotion || settled) return;
    const animation = ref.current?.getAnimations?.()[0];
    let frame: number;
    function tick() {
      const fraction = animation?.effect?.getComputedTiming().progress;
      if (
        !animation ||
        animation.playState === "finished" ||
        animation.playState === "idle"
      ) {
        setSettled(true);
        return;
      }
      if (fraction !== null && fraction !== undefined)
        setDisplayed(Math.round(xp * fraction));
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [reducedMotion, settled, xp]);

  if (reducedMotion || settled) return label;
  return (
    <span ref={ref} className="lt-xp-count">
      <span className="sr-only">{label}</span>
      <span aria-hidden="true">{t("lt.xp_value", { xp: displayed })}</span>
    </span>
  );
}

/** Current streak from the streak endpoint; null when it cannot be read (the tile is then left out). */
function useStreakDays(enabled: boolean) {
  const [days, setDays] = useState<number | null>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    session
      .request<{ current_days?: unknown }>("/v1/gamification/streak")
      .then((data) => {
        if (!active) return;
        setDays(
          typeof data.current_days === "number" &&
            Number.isFinite(data.current_days)
            ? data.current_days
            : null,
        );
      })
      .catch(() => active && setDays(null));
    return () => {
      active = false;
    };
  }, [enabled]);
  return days;
}

function NextLessonCard({
  next,
  courseId,
}: {
  next: FinishNextLesson;
  courseId: string;
}) {
  const { t, number } = useUiPreferences();
  const status = next.status;
  if (!status) return null;

  if (status === "insufficient_credits") {
    const required = next.requiredCredits;
    const balance = next.availableCredits;
    return (
      <>
        <div className="lt-next" data-next-lesson="insufficient_credits">
          <Icon name="gem" />
          <div>
            <strong>
              {typeof required === "number"
                ? t("lt.next_credits_count", { count: required })
                : t("lt.next_credits")}
            </strong>
            <p>
              {typeof balance === "number"
                ? t("lt.next_credits_balance", { balance: number(balance) })
                : t("lt.next_credits_saved")}
            </p>
          </div>
        </div>
        <AppLink href="/credits" className="btn sec">
          {t("lt.credit_options")}
        </AppLink>
      </>
    );
  }

  if (status === "failed") {
    return (
      <>
        <div className="lt-next" data-next-lesson="failed" role="alert">
          <Icon name="error" />
          <div>
            <strong>{t("lt.next_failed")}</strong>
            <p>{t("lt.next_failed_body")}</p>
          </div>
        </div>
        <button
          type="button"
          className="btn sec"
          onClick={() => navigateTo(`/course/${courseId}`)}
        >
          {t("lt.new_estimate")}
        </button>
      </>
    );
  }

  const ready = status === "current";
  return (
    <div
      className="lt-next"
      data-next-lesson={ready ? "ready" : "preparing"}
      role="status"
    >
      <Icon name={ready ? "check" : "hourglass"} />
      <div>
        <strong>{ready ? t("lt.next_ready") : t("lt.next_preparing")}</strong>
        <p>{ready ? t("lt.next_ready_body") : t("lt.next_preparing_body")}</p>
      </div>
    </div>
  );
}

/** S12 finish: check medallion, brand line, N3 tiles, daily goal, next-lesson state and two actions. */
export function LessonFinish({
  lessonId,
  courseId,
  review,
  topics,
  next,
  cast,
  appearance,
  teachBack,
}: {
  lessonId: string;
  courseId: string;
  /** A replay of a lesson already passed: no XP, no streak change. */
  review: boolean;
  topics: { resolved: number; total: number };
  next: FinishNextLesson;
  cast?: LessonCastSnapshot;
  appearance?: MascotAppearance;
  /** Show the teach-back panel (needs the course the lesson belongs to). */
  teachBack: boolean;
}) {
  const { t, number, reducedMotion } = useUiPreferences();
  const { award, failed, retry } = useAward(lessonId, !review);
  const streak = useStreakDays(!review);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  useEffect(() => {
    const owner = session.current()?.id;
    if (!review && owner)
      markPathCompletion({ owner, courseId, done: lessonId, current: next.id });
  }, [courseId, lessonId, next.id, review]);
  const pathHref = `/course/${courseId}`;
  const continueHref =
    next.id && next.status === "current" ? `/lesson/${next.id}` : pathHref;

  const xpValue = award ? (
    <EarnedXp key={award.xp} xp={award.xp} />
  ) : failed ? (
    "—"
  ) : (
    t("lt.checking")
  );
  const tiles: ReactNode = review ? null : (
    <div
      className="lt-tiles"
      aria-busy={(!award && !failed) || streak === undefined}
    >
      <StatTile
        tone="xp"
        label={t("lt.stat_xp")}
        value={xpValue}
        icon={<StatIcon name="bolt" />}
      />
      {typeof streak === "number" && (
        <StatTile
          tone="streak"
          label={t("lt.stat_streak")}
          value={t("lt.days", { count: streak })}
          icon={<StatIcon name="flame" />}
        />
      )}
      <StatTile
        tone="info"
        label={t("lt.stat_topics")}
        value={`${number(topics.resolved)} / ${number(topics.total)}`}
        icon={<Icon name="goal" />}
      />
    </div>
  );

  return (
    <div className="finish-screen lt-root lt-finish">
      <div
        className="lt-medallion"
        data-medallion
        data-motion={reducedMotion ? "static" : "play"}
      >
        <Icon name="check" />
      </div>
      <h1 ref={headingRef} tabIndex={-1} className="lt-finish-title">
        {t("lt.finish_title")}
      </h1>
      <p className="lt-finish-body">{t("lt.finish_body")}</p>

      {review && (
        <div className="ban info lt-review-done" role="status">
          <Icon name="info" />
          <div>
            <b>{t("lt.review_done")}</b>
            <p>{t("lt.review_done_body")}</p>
          </div>
        </div>
      )}
      {tiles}
      {award?.perfect && (
        <p className="lt-tiles-note">{t("lt.perfect_note")}</p>
      )}
      {failed && (
        <div className="lt-xp-error" role="alert">
          <p>{t("lt.xp_failed")}</p>
          <button type="button" className="btn sec" onClick={retry}>
            {t("lt.xp_retry")}
          </button>
        </div>
      )}
      <DailyGoal key={award || review ? "ready" : "pending"} />

      {teachBack && (
        <TeachBack courseId={courseId} lessonId={lessonId} cast={cast} />
      )}

      <NextLessonCard next={next} courseId={courseId} />

      <div className="lt-finish-actions">
        <AppLink
          href={continueHref}
          className="btn"
          data-action-level="primary"
        >
          {t("lt.continue")}
        </AppLink>
        <AppLink href={pathHref} className="btn sec">
          {t("lt.back_path")}
        </AppLink>
      </div>
      <div className="lt-finish-buo">
        <Mascot state="celebrate" size={96} appearance={appearance} labelled />
      </div>
    </div>
  );
}
