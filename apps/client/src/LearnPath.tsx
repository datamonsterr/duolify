import { Icon } from "./features/design/Icon";
import { closeOnEscape } from "./features/hotkeys/escape";
import { CourseUpdate } from "./features/sharing/CourseUpdate";
import { MissingLessons } from "./features/sharing/MissingLessons";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useUiPreferences } from "./features/design/localization/Preferences";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { api } from "./lib/api";
import { AuthError, session } from "./features/accounts/session";
import { RouteUnavailable } from "./features/shell/RouteBoundary";
import { useLessonTestTracerEnabled } from "./lib/features";
import {
  downloadCourseLibrary,
  getDownloadedCourses,
  removeCourseFromStorage,
  type CourseDownloadProgress,
} from "./features/player/library";
import { availableOffline } from "./features/player/cache";
import { BlockedCourseNotice } from "./features/sharing/BlockedCopy";
import { CopyOriginNotice } from "./features/sharing/CopyOriginNotice";
import { QuotePanel } from "./features/pricing/QuotePanel";
import { missingFailure, missingMessages } from "./features/sharing/missing";
import "./features/sharing/sharing.css";
import { CourseModerationBanner } from "./features/sharing/CourseModerationBanner";
import { AppLink } from "./lib/navigation";
import { CloseButton } from "./features/design/sheet/CloseButton";
import { CourseMenu, type CourseMenuItem } from "./features/path/CourseMenu";
import { PathNode } from "./features/path/PathNode";
import type { NodeProblem } from "./features/path/nodeState";

/** The course tree. Shared with the Learn home so it can start this fetch as soon as the list names the course. */
export function courseTreeQuery(courseId: string, owner: string) {
  return {
    queryKey: ["course", courseId, owner],
    queryFn: async () => {
      try {
        return await api.course(courseId);
      } catch (err) {
        if (
          err instanceof AuthError ||
          !(err instanceof TypeError || !navigator.onLine)
        )
          throw err;
        const downloaded = getDownloadedCourses(owner)[courseId];
        if (downloaded?.courseData) {
          return downloaded.courseData;
        }
        throw err;
      }
    },
    retry: false,
  };
}

// Below-the-fold panels load after the path itself, so the Learn home paints sooner.
const SteerCourse = lazy(() =>
  import("./features/steering/SteerCourse").then((m) => ({
    default: m.SteerCourse,
  })),
);
const ShareCoursePanel = lazy(() =>
  import("./features/sharing/ShareCourse").then((m) => ({
    default: m.ShareCoursePanel,
  })),
);
const PublicationDraftPanel = lazy(() =>
  import("./features/sharing/PublicationDraftPanel").then((m) => ({
    default: m.PublicationDraftPanel,
  })),
);
const TutorChat = lazy(() =>
  import("./features/chat/TutorChat").then((m) => ({ default: m.TutorChat })),
);

export function LearnPath({ courseId }: { courseId: string }) {
  const returnTo = useLocation({ select: (location) => location.pathname });
  const { t } = useUiPreferences();
  const queryClient = useQueryClient();
  const tracerEnabled = useLessonTestTracerEnabled();
  const [preparingId, setPreparingId] = useState<string | null>(null);
  // Lesson whose quote the learner is reviewing; prepare only runs after they accept it.
  const [quotingId, setQuotingId] = useState<string | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  // Lessons whose last prepare attempt failed or ran out of credits (path node states).
  const [problems, setProblems] = useState<Record<string, NodeProblem>>({});
  const [steer, setSteer] = useState<null | "steer" | "outline">(null);
  const steerChip = useRef<HTMLButtonElement>(null);
  const outlineChip = useRef<HTMLButtonElement>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [draftOpen, setDraftOpen] = useState(false);

  const [isOnline, setIsOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const [downloadProgress, setDownloadProgress] =
    useState<CourseDownloadProgress | null>(null);
  const [, setStorageVersion] = useState(0);

  const owner = session.current()?.id || "";
  // A published copy asks for a quote and consent first (MissingLessons), never a one-click prepare.
  const downloadedCourses = getDownloadedCourses(owner);
  const downloadedCourse = downloadedCourses[courseId];

  const {
    data: course,
    isPending,
    isError,
    error,
    refetch,
  } = useQuery(courseTreeQuery(courseId, owner));

  const handlePrepareLesson = (lessonId: string) => {
    setPrepareError(null);
    setQuotingId(lessonId);
  };

  const markProblem = (lessonId: string, problem?: NodeProblem) =>
    setProblems((all) => {
      const next = { ...all };
      if (problem) next[lessonId] = problem;
      else delete next[lessonId];
      return next;
    });

  const prepareWithQuote = async (lessonId: string, quoteId: string) => {
    setQuotingId(null);
    setPreparingId(lessonId);
    markProblem(lessonId);
    try {
      const prep = await session.request<{ id: string }>(
        `/v1/lessons/${encodeURIComponent(lessonId)}/prepare`,
        "POST",
        { quote_id: quoteId },
      );
      if (prep?.id) {
        // Poll the authenticated status endpoint. A plain EventSource cannot send the bearer
        // token, so the events stream answered 401 and the path stayed "preparing" forever.
        const statusPath = `/v1/lesson-generations/${encodeURIComponent(prep.id)}`;
        let state = "";
        for (
          let i = 0;
          i < 600 && state !== "completed" && state !== "failed";
          i++
        ) {
          await new Promise((resolve) =>
            setTimeout(resolve, i === 0 ? 300 : 1000),
          );
          try {
            state = (await session.request<{ state: string }>(statusPath))
              .state;
          } catch (err) {
            if (err instanceof AuthError && err.status === 404) break;
          }
        }
        setPreparingId(null);
        if (state === "failed") {
          setPrepareError(missingMessages.failed);
          markProblem(lessonId, "failed");
        }
        refetch();
        queryClient.invalidateQueries({ queryKey: ["course", courseId] });
      } else {
        setPreparingId(null);
        refetch();
        queryClient.invalidateQueries({ queryKey: ["course", courseId] });
      }
    } catch (err) {
      setPreparingId(null);
      const failure = missingFailure(err);
      setPrepareError(missingMessages[failure]);
      markProblem(
        lessonId,
        failure === "insufficient_credits" ? "needs-credits" : "failed",
      );
    }
  };

  const handleDownload = async () => {
    setDownloadProgress({
      courseId,
      completed: 0,
      total: 0,
      status: "downloading",
    });
    const result = await downloadCourseLibrary(
      courseId,
      (prog) => setDownloadProgress(prog),
      course,
    );
    setStorageVersion((v) => v + 1);
    if (!result.success && result.error) {
      setDownloadProgress({
        courseId,
        completed: 0,
        total: 0,
        status: "error",
        error: result.error,
      });
    }
  };

  const handleRemove = async () => {
    await removeCourseFromStorage(owner, courseId);
    setStorageVersion((v) => v + 1);
    setDownloadProgress(null);
  };

  if (isPending) return <p>{t("path.loading")}</p>;
  if (isError) {
    if (
      (error as { status?: number })?.status === 404 ||
      (error as { message?: string })?.message?.includes("404") ||
      (error as { message?: string })?.message?.includes("not found")
    ) {
      return <RouteUnavailable />;
    }
    return <p>{t("path.error")}</p>;
  }
  if (!course || course.availability === "unavailable") {
    return <RouteUnavailable />;
  }
  if (course.moderation_blocked) return <BlockedCourseNotice />;
  const directPrepare = tracerEnabled && !course.pinned_version;

  const offlineReason = !isOnline
    ? "You are offline. Connect to download."
    : undefined;
  const menuItems: CourseMenuItem[] = [
    {
      id: "share",
      label: "Share course",
      icon: "share",
      testId: "share-course",
      onSelect: () => setShareOpen(true),
    },
    {
      id: "preview",
      label: "Preview publication draft",
      icon: "eye",
      testId: "preview-publication-draft",
      onSelect: () => setDraftOpen(true),
    },
    {
      id: "cast",
      label: "Course Cast",
      icon: "friends",
      href: `/courses/${courseId}/cast`,
    },
    {
      id: "download",
      label: downloadedCourse ? "Update offline library" : "Download library",
      icon: "download",
      testId: "download-library",
      disabledReason:
        downloadProgress?.status === "downloading"
          ? "Download in progress."
          : offlineReason,
      onSelect: () => void handleDownload(),
    },
    ...(downloadedCourse
      ? [
          {
            id: "remove",
            label: "Remove from storage",
            icon: "close",
            testId: "remove-download",
            onSelect: () => void handleRemove(),
          } satisfies CourseMenuItem,
        ]
      : []),
  ];
  const canSteer = !course.visibility || course.visibility === "private";
  const steerChips = (
    <div className="unit-chips">
      <button
        type="button"
        ref={steerChip}
        className="unit-chip"
        aria-label="Steer course"
        aria-expanded={steer === "steer"}
        onClick={() => setSteer("steer")}
      >
        <Icon name="steer" />
        Steer
      </button>
      <button
        type="button"
        ref={outlineChip}
        className="unit-chip"
        aria-expanded={steer === "outline"}
        onClick={() => setSteer("outline")}
      >
        <Icon name="outline" />
        Outline
      </button>
    </div>
  );

  return (
    <>
      <div className="course-head">
        <div className="course-head-title">
          <div className="eyebrow">{t("path.title")}</div>
          <h1 data-tour="path">
            <bdi>{course.title}</bdi>
          </h1>
          <p dir="auto">{course.description}</p>
        </div>
        <div className="course-head-actions">
          <Suspense fallback={null}>
            <TutorChat courseId={courseId} />
          </Suspense>
          <CourseMenu items={menuItems} />
        </div>
      </div>
      <CopyOriginNotice origin={course.copy_origin} />
      <CourseModerationBanner courseId={courseId} />
      {course.example_slug ? (
        <p className="muted" data-testid="example-label">
          Example course · Free
        </p>
      ) : course.pinned_version ? (
        <p className="muted" data-testid="pinned-version">
          Published course · version {course.pinned_version}
        </p>
      ) : null}
      {course.pinned_version && !course.example_slug ? (
        <CourseUpdate
          courseId={courseId}
          onUpdated={() => {
            refetch();
            queryClient.invalidateQueries({ queryKey: ["course", courseId] });
          }}
        />
      ) : null}
      {course.pinned_version && !course.example_slug ? (
        <MissingLessons
          courseId={courseId}
          onChanged={() => {
            refetch();
            queryClient.invalidateQueries({ queryKey: ["course", courseId] });
          }}
        />
      ) : null}
      {course.example_slug &&
      course.units.length > 0 &&
      course.units.every((u) => u.lessons.every((l) => l.state === "done")) ? (
        <div className="card example-complete" data-testid="example-complete">
          <h2>You finished this example</h2>
          <p>
            Ready for a course about something you want to learn? Creating one
            starts with a free preview; nothing is generated until you confirm.
          </p>
          <AppLink className="duo-button primary" href="/courses/create">
            Create your own course
          </AppLink>
        </div>
      ) : null}
      {prepareError && <p role="alert">{prepareError}</p>}
      {quotingId && (
        <div className="missing-backdrop">
          <div
            className="missing-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Prepare lesson"
            onKeyDown={(e) => {
              closeOnEscape(e, () => setQuotingId(null), "learn");
            }}
          >
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <CloseButton onClick={() => setQuotingId(null)} />
            </div>
            <QuotePanel
              courseId={courseId}
              consent={{
                onAccepted: (quote) =>
                  void prepareWithQuote(quotingId, quote.id),
                onCancel: () => setQuotingId(null),
              }}
            />
          </div>
        </div>
      )}
      {canSteer && steer !== null && (
        <Suspense fallback={null}>
          <SteerCourse
            key={steer}
            courseId={courseId}
            open
            startAtReplan={steer === "outline"}
            trigger={steer === "outline" ? outlineChip : steerChip}
            onClose={() => setSteer(null)}
          />
        </Suspense>
      )}
      {shareOpen && (
        <Suspense fallback={null}>
          <ShareCoursePanel
            courseId={courseId}
            onClose={() => setShareOpen(false)}
          />
        </Suspense>
      )}
      {draftOpen && (
        <Suspense fallback={null}>
          <PublicationDraftPanel
            courseId={courseId}
            onClose={() => setDraftOpen(false)}
          />
        </Suspense>
      )}

      {/* Offline banner matching S08-Path canvas */}
      {!isOnline && (
        <div className="ban warn path-banner" role="status">
          <Icon name="offline" />
          <div>
            <b>Offline. Saved lessons are available.</b>
            <p>Progress syncs when you reconnect.</p>
          </div>
        </div>
      )}
      {Object.values(problems).includes("needs-credits") && (
        <div className="ban warn path-banner" role="status">
          <Icon name="gem" />
          <div>
            <b>Your next lesson needs credits</b>
            <p>Completed lessons stay open.</p>
          </div>
        </div>
      )}

      {/* Offline library status. The actions live in the course menu. */}
      {(downloadProgress || downloadedCourse) && (
        <div className="course-offline-controls path-banner">
          {downloadProgress?.status === "downloading" && (
            <div role="status" aria-live="polite">
              <progress
                value={downloadProgress.completed}
                max={Math.max(downloadProgress.total, 1)}
                aria-label="Download progress"
              />
              <small>
                Downloading {downloadProgress.completed} of{" "}
                {downloadProgress.total} lessons…
              </small>
            </div>
          )}
          {downloadProgress?.status === "completed" && (
            <div role="status" className="path-saved">
              Saved offline
            </div>
          )}
          {downloadProgress?.status === "error" && (
            <div role="alert" className="ban bad">
              <div>
                <b>
                  {downloadProgress.error === "subscription_required"
                    ? "Subscription required to download offline library."
                    : "Download failed. Please check connection and try again."}
                </b>
                <p>
                  {downloadProgress.error === "subscription_required"
                    ? "An active Learn, Plus, or Pro subscription is required to download an offline library."
                    : "Your downloaded lessons remain available offline."}
                </p>
                {downloadProgress.error === "subscription_required" && (
                  <div>
                    <Link to="/credits" className="btn vio">
                      See subscription options
                    </Link>
                  </div>
                )}
              </div>
            </div>
          )}
          {downloadedCourse && (
            <div className="muted">
              Stored offline: {downloadedCourse.lessonIds.length} lessons
              downloaded.
            </div>
          )}
        </div>
      )}
      {course.units.length === 0 && canSteer && (
        <div className="path-banner">{steerChips}</div>
      )}
      {course.units.map((unit, unitIndex) => {
        const complete = unit.lessons.filter((l) => l.state === "done").length;
        return (
          <section key={unit.title}>
            <div className="unit">
              <div className="unit-text">
                <small>
                  {`Unit ${unitIndex + 1} · ${complete} of ${unit.lessons.length} complete`}
                </small>
                <h2>
                  <bdi>{unit.title}</bdi>
                </h2>
              </div>
              {unitIndex === 0 && canSteer && steerChips}
            </div>
            <div className="path">
              {unit.lessons.map((lesson, index) => (
                <div className="node-row" key={lesson.id}>
                  <PathNode
                    lesson={lesson}
                    index={index}
                    returnTo={returnTo}
                    onPrepare={handlePrepareLesson}
                    ctx={{
                      directPrepare,
                      tracerEnabled,
                      online: isOnline,
                      saved: Boolean(
                        downloadedCourse?.lessonIds?.includes(lesson.id) ||
                        availableOffline(lesson.id),
                      ),
                      preparing: preparingId === lesson.id,
                      problem: problems[lesson.id],
                    }}
                  />
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}
