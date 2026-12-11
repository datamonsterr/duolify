import { Icon } from "../design/Icon";
import { Cluster } from "../design/layout";
import { ToastHost, dismissToast, showToast } from "../../components/toast";
import "./lesson-player.css";
import { PlayerFooter, PlayerHeader } from "./PlayerChrome";
import { PlayerOverflow } from "./PlayerOverflow";
import { courseTreeQuery } from "../path/courseTreeQuery";
import type { CourseSummary } from "../../lib/api";
import { PlayerCompanion } from "../../components/mascot";
import { ProgressFill } from "../design/ProgressFill";
import { invalidateCourseProgress } from "../../lib/courseQueries";
import { NarrationControl } from "../narration/NarrationControl";
import { SegmentNarration } from "../narration/SegmentNarration";
import { hasSegmentNarration, narratedDuration } from "../characters/narration";
import { VoicePanel } from "../narration/VoicePanel";
import { useUiPreferences } from "../design/localization/Preferences";
import { triggerFeedbackCue } from "../design/feedback/feedbackBridge";
import {
  Suspense,
  type CSSProperties,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  track,
  trackPlayer,
  trackPlayerRecovery,
  trackBookmarkAdded,
  trackBookmarkRemoved,
  trackCharacterRendered,
  trackCharacterRenderFallback,
  trackGuidedUi,
  trackNarrationMuted,
  trackNarrationSpeedChanged,
  trackCaptionsToggled,
  trackStudioWidgetInteracted,
} from "../../lib/analytics";
import { availableOffline, preparedDocument } from "../player/cache";
import { getDownloadedCourses } from "../player/library";
import { warmOfflineRoutes } from "../../lib/offlineRoutes";
import { preloadNarration } from "../narration/cache";
import {
  loadPlayerPreferences,
  savePlayerPreferences,
} from "../player/preferences";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { session } from "../accounts/session";
import { InteractionCard } from "../interactions/InteractionCard";
import { pendingCards } from "../interactions/queue";
import { useInteractionCardsEnabled } from "../../lib/features";
import {
  loadManifest,
  loadDocument,
  type Interaction,
  type Manifest,
} from "../player/manifest";
import {
  enqueueSyncEvent,
  generateActionKey,
  hasPendingSync,
  subscribeSyncStatus,
  synchronizeProgress,
} from "../player/sync";
import {
  loadPosition,
  readLocalPosition,
  writeLocalPosition,
  savePosition,
  playerReturnPath,
  type Position,
} from "../player/position";
import { PlaybackClock } from "../player/playback";
import {
  isSlideMessage,
  nextSlide,
  sendCommand,
  type PracticeWidget,
} from "./bridge";
import { alignedTimelineTimes, motionTimelineEnabled } from "./timeline";
import {
  PanelLayout,
  ResponsivePanel,
  sheetBelow75rem,
} from "../shell/AdaptiveLayouts";
import { useMobileLayout } from "../shell/useAdaptiveLayout";
import {
  exitStageFullscreen,
  requestStageFullscreen,
  useEnterOnRotate,
} from "./immersive/entry";
import { entryReducer, type ExitReason } from "./immersive/presentation";
import type { ImmersiveActions, ImmersiveView } from "./immersive/types";
import { useLatest } from "./immersive/useLatest";
import {
  pushPlaybackSettings,
  refreshPlaybackSettings,
} from "./immersive/settings";
import { useShellSession } from "../shell/ShellSession";
import { QuickNotePanel } from "../notes/QuickNotePanel";
import { RegionOutline } from "./immersive/RegionOutline";
import type { NoteArrival } from "./arrival";
import type { RegionRect } from "./immersive/gestures";
import { TutorChat } from "../chat/TutorChat";
import { bookmarkQueue } from "../notes/bookmark-queue";
import { createDefaultTracerManifest } from "../characters/fixtures";
import {
  generateMotionSlideHtml,
  type CompileV2,
} from "../characters/motion-slide";
import { playerSlideDocument } from "./slide-document";
import { SandboxFrame } from "./SandboxFrame";

const speeds = [1, 1.25, 1.5, 0.75];
// The immersive presentation is a lazy chunk: it never enters the first-load bundle.
const immersiveChunk = () => import("./immersive/ImmersiveUi");
const ImmersiveHost = lazy(() =>
  immersiveChunk().then((m) => ({ default: m.ImmersiveHost })),
);
const ImmersiveNotes = lazy(() =>
  immersiveChunk().then((m) => ({ default: m.ImmersiveNotes })),
);
const ImmersiveLayer = lazy(() =>
  immersiveChunk().then((m) => ({ default: m.ImmersiveLayer })),
);
/** KR-2 cards already shown (answered or skipped) in this page session, so a replay never nags. */
const cardsDone = new Set<string>();
const isInteractionCheckpoint = (id: string) => id.startsWith("interaction-");

// While playing, the server position is a heartbeat. Pause, seek, checkpoints, slide
// changes, hidden/pagehide and unmount still save at once, and every save also writes
// the local resume position, so a longer interval only widens the crash-loss window.
const POSITION_HEARTBEAT_MS = 10_000;

export function LessonPlayer({
  lessonId = "sky",
  returnTo,
  targetSlideId,
  initialSlide,
  noteArrival,
}: {
  lessonId?: string;
  returnTo?: string;
  targetSlideId?: string;
  initialSlide?: number;
  noteArrival?: NoteArrival;
} = {}) {
  if (lessonId === "tracer-default-cast" || lessonId.startsWith("tracer")) {
    return <TracerLessonPlayer lessonId={lessonId} returnTo={returnTo} />;
  }
  return (
    <StandardLessonPlayer
      lessonId={lessonId}
      returnTo={returnTo}
      targetSlideId={targetSlideId}
      initialSlide={initialSlide}
      noteArrival={noteArrival}
    />
  );
}

function StandardLessonPlayer({
  lessonId,
  returnTo,
  targetSlideId,
  initialSlide,
  noteArrival,
}: {
  lessonId: string;
  returnTo?: string;
  targetSlideId?: string;
  initialSlide?: number;
  noteArrival?: NoteArrival;
}) {
  const owner = session.current()?.id ?? "current";
  const shell = useShellSession();
  const exit = playerReturnPath(returnTo, shell.courseId());
  const manifest = useQuery({
    queryKey: ["lesson-manifest", owner, lessonId],
    queryFn: () => loadManifest(lessonId),
    retry: false,
    networkMode: "always",
    staleTime: 0,
  });
  // An opened lesson must replay offline: cache the lesson-test and course-list chunks too.
  useEffect(() => {
    if (manifest.isSuccess) void warmOfflineRoutes();
  }, [manifest.isSuccess]);
  useEffect(() => {
    if (manifest.error)
      trackPlayer("lesson_player_error", {
        lesson_id: lessonId,
        error_code:
          manifest.error.message === "offline_uncached"
            ? "offline_uncached"
            : manifest.error.message === "invalid_manifest"
              ? "invalid_manifest"
              : "manifest_unavailable",
      });
  }, [manifest.error, lessonId]);
  if (manifest.error)
    return (
      <PlayerRecovery
        offline={manifest.error.message === "offline_uncached"}
        exit={exit}
        retry={() => void manifest.refetch()}
      />
    );
  if (!manifest.data)
    return (
      <PlayerRecovery
        exit={exit}
        loading
        retry={() => void manifest.refetch()}
      />
    );
  return (
    <ResumePlayback
      key={`${owner}:${lessonId}:${manifest.data.version}`}
      manifest={manifest.data}
      returnTo={returnTo}
      targetSlideId={targetSlideId}
      initialSlide={initialSlide}
      noteArrival={noteArrival}
    />
  );
}

function TracerLessonPlayer({
  lessonId = "tracer-default-cast",
  returnTo,
}: {
  lessonId?: string;
  returnTo?: string;
}) {
  const { reducedMotion } = useUiPreferences();
  const sessionShell = useShellSession();
  const [index, setIndex] = useState(
    () => sessionShell.slides.get(lessonId) ?? 0,
  );
  useEffect(() => {
    sessionShell.slides.set(lessonId, index);
  }, [sessionShell, lessonId, index]);
  const [finished, setFinished] = useState(false);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [speedIndex, setSpeedIndex] = useState(0);
  const [slideTime, setSlideTime] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);

  const tracerManifest = useMemo(() => {
    return createDefaultTracerManifest();
  }, []);

  // v2 rig compiler: lazy chunk, fetched only when a cast member has a v2 document.
  const [compileV2, setCompileV2] = useState<CompileV2 | undefined>();
  const needsV2 = Object.values(tracerManifest.cast.speakers).some(
    (sp) => sp.document,
  );
  useEffect(() => {
    if (!needsV2) return;
    let live = true;
    void import("../characters/rig-v2").then((m) => {
      if (live) setCompileV2(() => m.compileV2);
    });
    return () => {
      live = false;
    };
  }, [needsV2]);

  const slides = useMemo(() => {
    return tracerManifest.slides.map((s) =>
      generateMotionSlideHtml(s, tracerManifest.cast, {
        compileV2,
        reducedMotion,
        offline: typeof navigator !== "undefined" ? !navigator.onLine : false,
      }),
    );
  }, [tracerManifest, reducedMotion, compileV2]);

  useEffect(() => {
    sendCommand(frame.current?.contentWindow ?? null, {
      type: "set_motion",
      reduced: reducedMotion,
    });
  }, [reducedMotion, index]);
  const [panel, setPanel] = useState<
    "Transcript" | "Ask tutor" | "Quick note" | null
  >(null);
  const [note, setNote] = useState("");
  const pause = () => {
    setIsPlaying(false);
    sendCommand(frame.current?.contentWindow ?? null, { type: "pause" });
  };
  const goToSlide = (nextIndex: number) => {
    setIndex(nextIndex);
    setSlideTime(0);
    setIsPlaying(true);
  };
  useEffect(() => {
    const playerFrame = frame.current;
    const onVisibility = () => {
      if (document.hidden) {
        setIsPlaying(false);
        sendCommand(frame.current?.contentWindow ?? null, { type: "pause" });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      sendCommand(playerFrame?.contentWindow ?? null, { type: "pause" });
    };
  }, []);

  // Keyboard navigation parity: Space for play/pause, Left/Right for seek
  const handleKeyAction = (code: string, key: string) => {
    if (code === "Space" || key === " ") {
      setIsPlaying((prev) => {
        const next = !prev;
        sendCommand(frame.current?.contentWindow ?? null, {
          type: next ? "play" : "pause",
        });
        return next;
      });
    } else if (code === "ArrowRight" || key === "ArrowRight") {
      setSlideTime((prev) => {
        const next = Math.min(3000, prev + 500);
        sendCommand(frame.current?.contentWindow ?? null, {
          type: "seek",
          time: next,
        });
        return next;
      });
    } else if (code === "ArrowLeft" || key === "ArrowLeft") {
      setSlideTime((prev) => {
        const next = Math.max(0, prev - 500);
        sendCommand(frame.current?.contentWindow ?? null, {
          type: "seek",
          time: next,
        });
        return next;
      });
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        e.code === "Space" ||
        e.key === " " ||
        e.code === "ArrowRight" ||
        e.key === "ArrowRight" ||
        e.code === "ArrowLeft" ||
        e.key === "ArrowLeft"
      ) {
        e.preventDefault();
        handleKeyAction(e.code, e.key);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    track("lesson_started", { lesson: lessonId });
  }, [lessonId]);
  useEffect(() => {
    track("slide_viewed", { slide: index + 1 });
  }, [index]);
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (!isSlideMessage(event, frame.current?.contentWindow ?? null)) return;
      if (event.data.type === "ended") {
        /* Learner advances when ready. */
      }

      if (event.data.type === "player_keydown") {
        handleKeyAction(event.data.code, event.data.key);
      } else if (event.data.type === "character_rendered") {
        trackCharacterRendered({
          speaker_key: event.data.speaker_key,
          character_version: event.data.character_version,
          rig_version: event.data.rig_version,
          expression: event.data.expression,
          offline: Boolean(event.data.offline),
          slide_id: event.data.slide_id,
        });
      } else if (event.data.type === "character_render_fallback") {
        trackCharacterRenderFallback({
          reason_code: event.data.reason_code,
          offline: Boolean(event.data.offline),
        });
      }
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [lessonId]);

  const exitPath = playerReturnPath(returnTo, sessionShell.courseId());

  if (finished)
    return (
      <div className="complete">
        <Icon name="sparkle" className="big-star" />
        <h1>Lesson complete!</h1>
        <p>Wonderful work. Your universe just got a little bigger.</p>
        <Link to={exitPath}>Back to your path</Link>
      </div>
    );

  return (
    <div className="player">
      <header className="focused-context">
        <Link className="shell-link" to={exitPath} onClick={pause}>
          Exit lesson
        </Link>
        <span>Course · Lesson</span>
      </header>
      <h1 tabIndex={-1}>Why the sky changes</h1>
      <div
        className="progress"
        role="progressbar"
        aria-label="Lesson slides"
        aria-valuemin={0}
        aria-valuemax={slides.length}
        aria-valuenow={index + 1}
      >
        <ProgressFill value={index + 1} max={slides.length} />
      </div>
      <p>
        Slide {index + 1} of {slides.length}
      </p>
      <PanelLayout
        panel={
          <ResponsivePanel
            title={panel ?? "Transcript"}
            open={panel !== null}
            onClose={() => setPanel(null)}
          >
            <p className="feedback badge-warning" role="status">
              Lesson paused
            </p>
            {panel === "Transcript" && (
              <p>
                {tracerManifest.slides[index]?.segments
                  .map((s) => s.text)
                  .join(" ")}
              </p>
            )}
            {panel === "Ask tutor" && (
              <>
                <p>
                  Tutor chat is not available yet. You can keep learning or read
                  the transcript.
                </p>
                <button
                  className="duo-button quiet"
                  onClick={() => setPanel("Transcript")}
                >
                  Read transcript
                </button>
              </>
            )}
            <div hidden={panel !== "Quick note"}>
              <label>
                Your note
                <textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <p>
                This draft stays here until you leave the lesson. Saving isn't
                available yet.
              </p>
              <button className="duo-button quiet" disabled>
                Save quick note unavailable
              </button>
            </div>
          </ResponsivePanel>
        }
      >
        <SandboxFrame
          ref={frame}
          title={`Slide ${index + 1}`}
          html={slides[index]!}
          onLoad={() => {
            sendCommand(frame.current?.contentWindow ?? null, {
              type: "set_motion",
              reduced: reducedMotion,
            });
            sendCommand(frame.current?.contentWindow ?? null, {
              type: "rate",
              rate: speeds[speedIndex],
            });
            if (!isPlaying)
              sendCommand(frame.current?.contentWindow ?? null, {
                type: "pause",
              });
          }}
        />
        <div className="controls player-controls">
          <button
            onClick={() => goToSlide(Math.max(0, index - 1))}
            disabled={index === 0}
          >
            Previous
          </button>
          <button
            aria-label="Replay slide"
            onClick={() => {
              setSlideTime(0);
              setIsPlaying(true);
              sendCommand(frame.current?.contentWindow ?? null, {
                type: "seek",
                time: 0,
              });
            }}
          >
            Replay
          </button>
          <button
            onClick={() => {
              const nextPlaying = !isPlaying;
              setIsPlaying(nextPlaying);
              sendCommand(frame.current?.contentWindow ?? null, {
                type: nextPlaying ? "play" : "pause",
              });
            }}
          >
            {isPlaying ? "Pause" : "Play"}
          </button>
          <div className="audio-timeline">
            <input
              className="audio-timeline-slider"
              type="range"
              min={0}
              max={3000}
              step={100}
              value={slideTime}
              style={
                {
                  "--range-fill": `${(slideTime / 3000) * 100}%`,
                } as CSSProperties
              }
              aria-label="Slide time"
              aria-valuetext={`${Math.floor(slideTime / 1000)}:${String(Math.floor((slideTime % 1000) / 100)).padStart(2, "0")} of 0:03`}
              onChange={(event) => {
                const time = Number(event.currentTarget.value);
                setSlideTime(time);
                setIsPlaying(true);
                sendCommand(frame.current?.contentWindow ?? null, {
                  type: "seek",
                  time,
                });
              }}
            />
            <span aria-hidden="true">
              {Math.floor(slideTime / 1000)}:
              {String(Math.floor((slideTime % 1000) / 100)).padStart(2, "0")} /
              0:03
            </span>
          </div>
          <button
            aria-label={`Speed ${speeds[speedIndex]}x`}
            onClick={() => {
              const nextIndex = (speedIndex + 1) % speeds.length;
              setSpeedIndex(nextIndex);
              sendCommand(frame.current?.contentWindow ?? null, {
                type: "rate",
                rate: speeds[nextIndex],
              });
            }}
          >
            {speeds[speedIndex]}×
          </button>
          <button
            aria-label={isMuted ? "Unmute narration" : "Mute narration"}
            aria-pressed={isMuted}
            onClick={() => setIsMuted(!isMuted)}
          >
            {isMuted ? "Unmute" : "Mute"}
          </button>
          <button
            className="primary"
            onClick={() => {
              if (index === slides.length - 1) {
                setFinished(true);
                invalidateCourseProgress();
                triggerFeedbackCue("completion");
              } else goToSlide(nextSlide(index, slides.length));
            }}
          >
            {index === slides.length - 1 ? "Finish lesson" : "Next"}
          </button>
        </div>
        <div className="panel-tools" aria-label="Lesson tools">
          {(["Transcript", "Ask tutor", "Quick note"] as const).map((name) => (
            <button
              className="duo-button quiet"
              key={name}
              aria-expanded={panel === name}
              onClick={() => {
                pause();
                setPanel(name);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      </PanelLayout>
      {index + 1 < slides.length && (
        <SandboxFrame
          title="Preloaded slide"
          hidden
          html={slides[index + 1]!}
        />
      )}
    </div>
  );
}

function PlayerRecovery({
  loading = false,
  offline = false,
  retry,
  exit,
}: {
  loading?: boolean;
  offline?: boolean;
  retry: () => void;
  exit: string;
}) {
  return (
    <section className="player player-recovery" aria-busy={loading}>
      <Link
        className="shell-link"
        to={exit}
        onClick={() => {
          if (offline) trackPlayerRecovery("exit");
        }}
      >
        Exit lesson
      </Link>
      <h1>
        {loading
          ? "Loading lesson…"
          : offline
            ? "This lesson isn't downloaded"
            : "Lesson unavailable"}
      </h1>
      <p role={loading ? "status" : "alert"}>
        {loading
          ? "Getting your slides ready."
          : offline
            ? "Return to saved lessons, or download this lesson when you're online."
            : "Lesson unavailable. Check your connection and enrollment, then retry."}
      </p>
      {!loading && (
        <button
          className="duo-button primary"
          onClick={() => {
            if (offline) trackPlayerRecovery("retry");
            retry();
          }}
        >
          Retry
        </button>
      )}
    </section>
  );
}

function ResumePlayback({
  manifest,
  returnTo,
  targetSlideId,
  initialSlide,
  noteArrival,
}: {
  manifest: Manifest;
  returnTo?: string;
  targetSlideId?: string;
  initialSlide?: number;
  noteArrival?: NoteArrival;
}) {
  const owner = session.current()?.id ?? "current";
  const position = useQuery({
    queryKey: ["lesson-position", owner, manifest.lesson_id, manifest.version],
    queryFn: () => loadPosition(manifest),
    retry: false,
    networkMode: "always",
    staleTime: 0,
  });
  if (position.isPending)
    return (
      <PlayerRecovery
        loading
        retry={() => void position.refetch()}
        exit={playerReturnPath(returnTo, manifest.course_id)}
      />
    );
  return (
    <ManifestPlayback
      manifest={manifest}
      returnTo={returnTo}
      initial={readLocalPosition(owner, manifest) ?? position.data ?? null}
      restoreError={!!position.error}
      targetSlideId={targetSlideId}
      initialSlide={initialSlide}
      noteArrival={noteArrival}
    />
  );
}

function ManifestPlayback({
  manifest,
  returnTo,
  initial,
  restoreError,
  targetSlideId,
  initialSlide,
  noteArrival,
}: {
  manifest: Manifest;
  returnTo?: string;
  initial: Position | null;
  restoreError: boolean;
  targetSlideId?: string;
  initialSlide?: number;
  noteArrival?: NoteArrival;
}) {
  const [index, setIndex] = useState(() => {
    if (
      initialSlide !== undefined &&
      !isNaN(initialSlide) &&
      initialSlide >= 0 &&
      initialSlide < manifest.slides.length
    ) {
      return initialSlide;
    }
    if (targetSlideId) {
      const targetIdx = manifest.slides.findIndex(
        (s) => s.slide_id === targetSlideId,
      );
      if (targetIdx !== -1) return targetIdx;
      const parsed = parseInt(targetSlideId, 10);
      if (
        !isNaN(parsed) &&
        parsed >= 0 &&
        parsed < manifest.slides.length &&
        String(parsed) === targetSlideId
      ) {
        return parsed;
      }
      return 0;
    }
    return Math.max(
      0,
      manifest.slides.findIndex((s) => s.slide_id === initial?.slide_id),
    );
  });
  const initialPrefs = useMemo(() => loadPlayerPreferences(), []);
  const [rate, setRate] = useState(initialPrefs.rate);
  const [muted, setMuted] = useState(initialPrefs.muted);
  // Opening a note's moment wins over the saved position; the first navigation ends it.
  const [arrival, setArrival] = useState(noteArrival);
  const [resuming, setResuming] = useState(!!initial && !noteArrival);
  const started = useRef(false);
  // Immersive mode is a second presentation of this player: the state above is
  // not touched when it opens or closes, and SlidePlayback is never remounted by it.
  const [entry, dispatchEntry] = useReducer(entryReducer, null);
  const [immersiveReady, setImmersiveReady] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [autoAdvance, setAutoAdvance] = useState(initialPrefs.autoplay);
  const [fullscreenOnRotate, setFullscreenOnRotate] = useState(
    initialPrefs.fullscreenOnRotate,
  );
  // Stored per Learner: pick up what the Learner chose on another device, offline-safe.
  useEffect(() => {
    let active = true;
    void refreshPlaybackSettings().then((value) => {
      if (!active || !value) return;
      setAutoAdvance(value.autoplay);
      setFullscreenOnRotate(value.fullscreen_on_rotate);
    });
    return () => {
      active = false;
    };
  }, []);
  const root = useRef<HTMLDivElement>(null);
  const [keyboardEntry, setKeyboardEntry] = useState(false);
  const indexRef = useLatest(index);
  const exitReason = useRef<ExitReason>("control");
  const entryRef = useLatest(entry);
  const slideCount = manifest.slides.length;
  const enter = useCallback(
    (trigger: "control" | "rotation", viaKeyboard = false) => {
      if (entryRef.current) return;
      setKeyboardEntry(viaKeyboard);
      if (trigger === "control") void requestStageFullscreen(root.current);
      entryRef.current = { trigger };
      dispatchEntry({ type: "enter", trigger });
      setAnnouncement(
        `Immersive mode on. Slide ${indexRef.current + 1} of ${slideCount}`,
      );
    },
    [slideCount, entryRef, indexRef],
  );
  const exit = useCallback(
    (reason: ExitReason) => {
      if (!entryRef.current) return;
      exitReason.current = reason;
      entryRef.current = null;
      dispatchEntry({ type: "exit", reason });
      setImmersiveReady(false);
      exitStageFullscreen();
      setAnnouncement("Immersive mode off. Back to the lesson.");
      // Let fullscreen settle, but keep any interaction with the controls after exit.
      const restoreFocus = new AbortController();
      const options = { capture: true, signal: restoreFocus.signal };
      for (const event of ["pointerdown", "keydown", "click"])
        document.addEventListener(event, () => restoreFocus.abort(), options);
      setTimeout(() => {
        const shouldRestore = !restoreFocus.signal.aborted && !entryRef.current;
        restoreFocus.abort();
        if (shouldRestore)
          root.current
            ?.querySelector<HTMLElement>("#immersive-enter")
            ?.focus({ preventScroll: true });
      }, 60);
    },
    [entryRef],
  );
  useEnterOnRotate(fullscreenOnRotate, entry, (a) =>
    a === "enter" ? enter("rotation") : exit("rotation"),
  );
  return (
    <div ref={root} className="immersive-root" data-testid="immersive-root">
      <SlidePlayback
        key={manifest.slides[index].slide_id}
        manifest={manifest}
        index={index}
        initialTime={
          arrival ? arrival.timeMs : resuming ? (initial?.time_ms ?? 0) : 0
        }
        autoplay={!resuming && !arrival}
        highlight={arrival?.rect}
        rate={rate}
        onRate={(newRate) => {
          setRate(newRate);
          savePlayerPreferences({ rate: newRate });
        }}
        muted={muted}
        onMute={(newMuted) => {
          setMuted(newMuted);
          savePlayerPreferences({ muted: newMuted });
        }}
        restoreError={restoreError}
        exit={playerReturnPath(returnTo, manifest.course_id)}
        onNavigate={(next) => {
          setResuming(false);
          setArrival(undefined);
          setIndex(next);
        }}
        onStart={() => {
          if (!started.current) {
            started.current = true;
            trackPlayer("lesson_started", {
              lesson_id: manifest.lesson_id,
              course_id: manifest.course_id,
            });
          }
        }}
        immersive={entry !== null && immersiveReady}
        onEnterImmersive={(viaKeyboard) => enter("control", viaKeyboard)}
        onExitImmersive={() => exit("control")}
        autoAdvance={autoAdvance}
        onAutoAdvance={(on) => {
          setAutoAdvance(on);
          savePlayerPreferences({ autoplay: on });
          void pushPlaybackSettings({ autoplay: on });
        }}
        fullscreenOnRotate={fullscreenOnRotate}
        onFullscreenOnRotate={(on) => {
          setFullscreenOnRotate(on);
          savePlayerPreferences({ fullscreenOnRotate: on });
          void pushPlaybackSettings({ fullscreen_on_rotate: on });
        }}
      />
      {entry && (
        <Suspense fallback={null}>
          <ImmersiveHost
            trigger={entry.trigger}
            courseId={manifest.course_id}
            lessonId={manifest.lesson_id}
            viaKeyboard={keyboardEntry}
            getSlideIndex={() => indexRef.current}
            getExitReason={() => exitReason.current}
            onReady={() => setImmersiveReady(true)}
            onExit={exit}
          />
        </Suspense>
      )}
      <p className="imm-sr" role="status">
        {announcement}
      </p>
    </div>
  );
}

function SlidePlayback({
  manifest,
  index,
  initialTime,
  autoplay,
  rate,
  onRate,
  onNavigate,
  onStart,
  restoreError,
  exit,
  muted,
  onMute,
  immersive,
  onEnterImmersive,
  onExitImmersive,
  autoAdvance,
  onAutoAdvance,
  fullscreenOnRotate,
  onFullscreenOnRotate,
  highlight,
}: {
  highlight?: RegionRect;
  manifest: Manifest;
  index: number;
  immersive: boolean;
  onEnterImmersive: (viaKeyboard: boolean) => void;
  onExitImmersive: () => void;
  autoAdvance: boolean;
  onAutoAdvance: (on: boolean) => void;
  fullscreenOnRotate: boolean;
  onFullscreenOnRotate: (on: boolean) => void;
  initialTime: number;
  autoplay: boolean;
  rate: number;
  onRate: (rate: number) => void;
  onNavigate: (index: number) => void;
  onStart: () => void;
  restoreError: boolean;
  exit: string;
  muted: boolean;
  onMute: (muted: boolean) => void;
}) {
  const lessonId = manifest.lesson_id,
    slide = manifest.slides[index];
  const navigate = useNavigate();
  const owner = session.current()?.id ?? "current";
  const shell = useShellSession();
  const { reducedMotion, t } = useUiPreferences();
  const frame = useRef<HTMLIFrameElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const effectiveDuration = Math.max(
    slide.duration_ms,
    slide.narration?.duration_ms ?? 0,
    narratedDuration(slide),
  );
  const [clock] = useState(() => {
    const c = new PlaybackClock(effectiveDuration, initialTime);
    c.rate(rate, performance.now());
    return c;
  });
  const playback = useSyncExternalStore(clock.subscribe, clock.snapshot);
  const [ready, setReady] = useState(false);
  const [unsaved, setUnsaved] = useState(restoreError);
  const [pendingSync, setPendingSync] = useState(() =>
    hasPendingSync(owner, lessonId),
  );
  const [checkpoint, setCheckpoint] = useState(false);
  const heldWidget = useRef<PracticeWidget | null>(null);
  const command = useCallback(
    (value: Parameters<typeof sendCommand>[1]) =>
      sendCommand(frame.current?.contentWindow ?? null, value),
    [frame],
  );
  // KR-2 cards: `null` flag means the API was unreachable, so the manifest (served only while the
  // flag is on) decides; a cached Lesson keeps its cards offline.
  const cardsEnabled = useInteractionCardsEnabled();
  const [card, setCard] = useState<Interaction | null>(null);
  const cardRef = useRef<Interaction | null>(null);
  const pendingFor = useCallback(
    (guess: boolean) =>
      cardsEnabled === false
        ? []
        : pendingCards(
            manifest.interactions,
            slide.slide_id,
            guess,
            cardsDone,
            lessonId,
          ),
    [cardsEnabled, manifest.interactions, slide.slide_id, lessonId],
  );
  const cardsFor = useCallback(
    (guess: boolean) => pendingFor(guess)[0],
    [pendingFor],
  );
  const openCard = useCallback(
    (next: Interaction) => {
      cardsDone.add(`${lessonId}:${next.checkpoint_id}`);
      clock.pause(performance.now());
      command({ type: "tick", time: clock.snapshot().time });
      command({ type: "pause" });
      cardRef.current = next;
      setCard(next);
    },
    [clock, command, lessonId],
  );
  const resumeAfterCard = useCallback(() => {
    if (document.hidden || clock.snapshot().ended) return;
    clock.play(performance.now());
    command({ type: "play" });
  }, [clock, command]);
  // Cards open on their own, so focus returns to Play/Pause when one closes.
  const cardReturnFocus = useCallback(
    () => document.querySelector<HTMLElement>('[data-imm="play"]'),
    [],
  );
  const closeCard = useCallback(() => {
    const was = cardRef.current;
    cardRef.current = null;
    setCard(null);
    if (was?.kind === "guess_first" && !clock.snapshot().playing)
      resumeAfterCard();
    // Closing cards can share the final Slide: show the next one in order.
    else if (was && was.kind !== "guess_first") {
      const next = pendingFor(false)[0];
      if (next) openCard(next);
    }
  }, [clock, resumeAfterCard, pendingFor, openCard]);
  const [captionsVisible, setCaptionsVisible] = useState(
    () => loadPlayerPreferences().captions,
  );

  useEffect(() => {
    if (index + 1 < manifest.slides.length) {
      void preloadNarration(manifest.slides[index + 1]);
    }
  }, [index, manifest.slides]);
  const [assetError, setAssetError] = useState(false);
  const [panel, setPanel] = useState<
    "Transcript" | "Ask tutor" | "Quick note" | "Voice" | null
  >(null);
  const viewed = useRef(initialTime === slide.duration_ms);
  const reached = useRef(new Set<string>());
  const saveRevision = useRef(0);

  const [bookmarkVersion, setBookmarkVersion] = useState(0);

  useEffect(() => {
    shell.slides.set(lessonId, index);
  }, [shell, lessonId, index]);

  const isBookmarked = useMemo(() => {
    void bookmarkVersion;
    return bookmarkQueue
      .getQueue()
      .some(
        (b) =>
          b.lessonId === lessonId &&
          b.slideId === index &&
          b.status !== "removal_pending",
      );
  }, [lessonId, index, bookmarkVersion]);

  const handleToggleBookmark = async () => {
    if (isBookmarked) {
      bookmarkQueue.enqueueRemoval({
        lessonId,
        slideId: index,
      });
      setBookmarkVersion((v) => v + 1);
      dismissToast("bookmark");
      trackBookmarkRemoved({
        targetType: "slide",
        courseId: manifest.course_id,
        lessonId,
        slideId: index,
      });
      try {
        await session.request("/v1/bookmarks/remove", "POST", {
          lesson_id: lessonId,
          slide_id: index,
        });
      } catch {
        // Offline
      }
    } else {
      const queued = bookmarkQueue.enqueue({
        courseId: manifest.course_id,
        courseTitle:
          manifest.course_id === "astronomy"
            ? "Astronomy"
            : manifest.title || "Course",
        lessonId,
        lessonTitle: manifest.title || "Why the sky changes",
        slideId: index,
        slideTitle: `Slide ${index + 1}`,
        targetType: "slide",
      });
      setBookmarkVersion((v) => v + 1);
      showToast({
        id: "bookmark",
        message: "Slide bookmarked",
        action: { label: "Undo", onAction: () => void handleUndoBookmark() },
        ttlMs: 6000,
      });
      trackBookmarkAdded({
        targetType: "slide",
        courseId: manifest.course_id,
        lessonId,
        slideId: index,
      });
      try {
        const res = await session.request<{ id: string }>(
          "/v1/bookmarks",
          "POST",
          {
            action_key: queued.actionKey,
            lesson_id: lessonId,
            slide_id: index,
            target_type: "slide",
          },
        );
        if (res?.id) {
          bookmarkQueue.markSynced(queued.actionKey, res.id);
        }
      } catch {
        // Offline
      }
    }
  };

  const handleUndoBookmark = async () => {
    bookmarkQueue.enqueueRemoval({
      lessonId,
      slideId: index,
    });
    setBookmarkVersion((v) => v + 1);
    trackBookmarkRemoved({
      targetType: "slide",
      courseId: manifest.course_id,
      lessonId,
      slideId: index,
    });
    try {
      await session.request("/v1/bookmarks/remove", "POST", {
        lesson_id: lessonId,
        slide_id: index,
      });
    } catch {
      // Offline
    }
  };

  useEffect(() => {
    return subscribeSyncStatus(() => {
      setPendingSync(hasPendingSync(owner, lessonId));
    });
  }, [owner, lessonId]);

  useEffect(() => {
    const onOnline = () => {
      if (hasPendingSync(owner, lessonId)) {
        void synchronizeProgress(owner, lessonId)
          .then(() => {
            setPendingSync(hasPendingSync(owner, lessonId));
            setUnsaved(false);
          })
          .catch(() => {});
      }
    };
    window.addEventListener("online", onOnline);
    if (
      typeof navigator !== "undefined" &&
      navigator.onLine &&
      hasPendingSync(owner, lessonId)
    ) {
      onOnline();
    }
    return () => {
      window.removeEventListener("online", onOnline);
    };
  }, [owner, lessonId]);

  const slideDocument = useQuery({
    queryKey: [
      "lesson-document",
      owner,
      lessonId,
      manifest.version,
      slide.slide_id,
    ],
    queryFn: () => loadDocument(slide),
    initialData: () => preparedDocument(slide),
    retry: false,
    networkMode: "always",
  });
  const queryClient = useQueryClient();
  const { data: course } = useQuery(courseTreeQuery(manifest.course_id, owner));
  const downloaded = getDownloadedCourses(owner)[manifest.course_id];
  const courseTitle =
    course?.title ||
    downloaded?.title ||
    queryClient
      .getQueryData<CourseSummary[]>(["courses", owner])
      ?.find((course) => course.id === manifest.course_id)?.title;
  const unitTitle = (course ?? downloaded?.courseData)?.units?.find((unit) =>
    unit.lessons.some((lesson) => lesson.id === lessonId),
  )?.title;
  const courseContext = [courseTitle, unitTitle].filter(Boolean).join(" · ");
  const compactControls = useMobileLayout();
  useEffect(() => {
    const nextSlide = manifest.slides[index + 1];
    if (nextSlide) {
      void queryClient.prefetchQuery({
        queryKey: [
          "lesson-document",
          owner,
          lessonId,
          manifest.version,
          nextSlide.slide_id,
        ],
        queryFn: () => loadDocument(nextSlide),
      });
    }
  }, [index, manifest, owner, lessonId, queryClient]);
  const { data: timelineTimes } = useQuery({
    queryKey: [
      "lesson-timeline",
      owner,
      lessonId,
      manifest.version,
      slide.slide_id,
      slide.narration,
      slide.segments,
    ],
    queryFn: () => alignedTimelineTimes(slide),
    enabled:
      motionTimelineEnabled() &&
      slide.narration_status === "ready" &&
      !!slide.timeline?.some((step) => typeof step.at === "object"),
    retry: false,
    staleTime: Infinity,
    networkMode: "always",
  });
  useEffect(() => {
    if (ready && timelineTimes)
      command({ type: "timeline_times", times: timelineTimes });
  }, [command, ready, timelineTimes]);
  const persist = useCallback(() => {
    const revision = ++saveRevision.current;
    const timeMs = Math.round(clock.snapshot().time);
    const position = {
      version: manifest.version,
      slide_id: slide.slide_id,
      time_ms: timeMs,
    };
    writeLocalPosition(owner, lessonId, position);

    const event = {
      action_key: generateActionKey(),
      lesson_id: lessonId,
      version: manifest.version,
      slide_id: slide.slide_id,
      time_ms: timeMs,
      occurred_at: new Date().toISOString(),
    };

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      enqueueSyncEvent(owner, event);
      setPendingSync(true);
      return;
    }

    void savePosition(owner, lessonId, position).then(
      () => {
        if (revision === saveRevision.current) {
          setUnsaved(false);
          if (hasPendingSync(owner, lessonId)) {
            void synchronizeProgress(owner, lessonId).then(() => {
              setPendingSync(hasPendingSync(owner, lessonId));
            });
          }
        }
      },
      () => {
        if (revision === saveRevision.current) {
          setUnsaved(true);
        }
        trackPlayer("lesson_player_error", {
          lesson_id: lessonId,
          slide_id: slide.slide_id,
          error_code: "position_unavailable",
        });
      },
    );
  }, [clock, owner, lessonId, manifest.version, slide.slide_id]);

  const pause = useCallback(() => {
    const wasPlaying = clock.snapshot().playing;
    clock.pause(performance.now());
    if (!heldWidget.current)
      command({
        type: wasPlaying ? "tick" : "seek",
        time: clock.snapshot().time,
      });
    command({ type: "pause" });
    if (wasPlaying)
      trackPlayer("slide_paused", {
        lesson_id: lessonId,
        slide_id: slide.slide_id,
        index,
      });
    persist();
  }, [clock, command, index, lessonId, slide.slide_id, persist]);
  const seek = useCallback(
    (time: number) => {
      heldWidget.current = null;
      clock.seek(time, performance.now());
      command({ type: "seek", time: clock.snapshot().time });
      command({ type: clock.snapshot().playing ? "play" : "pause" });
      persist();
    },
    [clock, command, persist],
  );
  const toggle = useCallback(() => {
    if (cardRef.current) return;
    if (clock.snapshot().playing) pause();
    else if (!document.hidden && !panel) {
      heldWidget.current = null;
      clock.play(performance.now());
      command({ type: "play" });
    }
  }, [clock, pause, panel, command]);
  const replay = () => {
    heldWidget.current = null;
    viewed.current = false;
    reached.current.clear();
    setCheckpoint(false);
    clock.replay(performance.now());
    command({ type: "seek", time: 0 });
    command({ type: "play" });
    trackPlayer("slide_replayed", {
      lesson_id: lessonId,
      slide_id: slide.slide_id,
      index,
    });
    persist();
  };
  const cycleSpeed = () => {
    const next = speeds[(speeds.indexOf(rate) + 1) % speeds.length];
    clock.rate(next, performance.now());
    onRate(next);
    command({ type: "rate", rate: next });
    trackNarrationSpeedChanged({
      lesson_id: lessonId,
      slide_id: slide.slide_id,
      speed: next,
    });
  };
  const toggleMute = () => {
    const next = !muted;
    onMute(next);
    trackNarrationMuted({
      lesson_id: lessonId,
      slide_id: slide.slide_id,
      muted: next,
    });
  };
  const toggleCaptions = () => {
    const next = !captionsVisible;
    setCaptionsVisible(next);
    savePlayerPreferences({ captions: next });
    trackCaptionsToggled({
      lesson_id: lessonId,
      slide_id: slide.slide_id,
      captions: next,
    });
  };
  // Opening a panel pauses playback; closing it puts the slide and time back exactly once.
  const opened = useRef<{ index: number; time: number } | null>(null);
  const openPanel = (name: NonNullable<typeof panel>) => {
    pause();
    if (panel === null) opened.current = { index, time: clock.snapshot().time };
    setPanel(name);
  };
  const closePanel = () => {
    const saved = opened.current;
    opened.current = null;
    setPanel(null);
    if (!saved) return;
    if (saved.index !== index) onNavigate(saved.index);
    else if (Math.abs(clock.snapshot().time - saved.time) > 1) seek(saved.time);
  };
  useEffect(() => {
    if (panel === "Ask tutor")
      trackGuidedUi({ event: "ui_sheet_opened", sheetId: "lesson_tutor" });
  }, [panel]);
  useEffect(() => {
    if (slideDocument.error) {
      const isAsset =
        slideDocument.error.message === "asset_unavailable" ||
        slideDocument.error.message.includes("asset") ||
        (slide.assets && slide.assets.length > 0);
      trackPlayer("lesson_player_error", {
        lesson_id: lessonId,
        slide_id: slide.slide_id,
        error_code: isAsset ? "asset_unavailable" : "document_unavailable",
      });
    }
  }, [slideDocument.error, lessonId, slide.slide_id, slide.assets]);
  useEffect(() => {
    command({ type: "set_motion", reduced: reducedMotion });
  }, [command, reducedMotion]);
  useEffect(() => {
    const visibility = () => {
      if (document.hidden) pause();
    };
    const pagehide = () => pause();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pagehide);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pagehide);
      clock.pause(performance.now());
      persist();
    };
  }, [clock, pause, persist]);
  useEffect(() => {
    if (!ready) return;
    let lastSave = performance.now();
    const timer = window.setInterval(() => {
      if (!clock.snapshot().playing) return;
      clock.tick(performance.now());
      const currentTime = clock.snapshot().time;
      command({ type: "tick", time: Math.min(currentTime, slide.duration_ms) });
      if (performance.now() - lastSave >= POSITION_HEARTBEAT_MS) {
        persist();
        lastSave = performance.now();
      }
    }, 50);
    const listener = (event: MessageEvent) => {
      if (!event.data || typeof event.data !== "object") return;

      if (
        !isSlideMessage(
          event,
          frame.current?.contentWindow ?? null,
          slide.checkpoints.map((c) => c.id),
          slide.timeline?.some((step) => /^__.+-hold$/.test(step.target))
            ? index
            : undefined,
        )
      )
        return;
      if (event.data.type === "hold") {
        const { at_ms, widget } = event.data;
        const state = clock.snapshot();
        if (
          heldWidget.current === null &&
          at_ms <= state.time &&
          at_ms < slide.duration_ms
        ) {
          heldWidget.current = widget;
          const now = performance.now();
          clock.pause(now);
          clock.seek(at_ms, now);
          command({ type: "pause" });
        }
        return;
      }
      if (event.data.type === "widget_interacted") {
        const { widget, outcome, slide_index } = event.data;
        if (heldWidget.current === widget) {
          heldWidget.current = null;
          trackStudioWidgetInteracted({
            course_id: manifest.course_id,
            lesson_id: lessonId,
            slide_index,
            widget,
            outcome,
          });
          if (!document.hidden && !panel && !cardRef.current) {
            clock.play(performance.now());
            command({ type: "play" });
          }
        }
        return;
      }
      if (event.data.type === "asset_error") {
        setAssetError(true);
        trackPlayer("lesson_player_error", {
          lesson_id: lessonId,
          slide_id: slide.slide_id,
          error_code: "asset_unavailable",
        });
      } else if (event.data.type === "checkpoint") {
        const name = event.data.name;
        const point = slide.checkpoints.find((c) => c.id === name);
        if (
          point &&
          clock.snapshot().time >= point.at_ms &&
          !reached.current.has(name)
        ) {
          reached.current.add(name);
          if (isInteractionCheckpoint(name)) {
            // Only the opening card is time-triggered; the others wait for the Slide to end.
            const guess = cardsFor(true);
            if (guess && guess.checkpoint_id === name && initialTime === 0)
              openCard(guess);
          } else {
            setCheckpoint(true);
            persist();
          }
        }
      } else if (
        !viewed.current &&
        clock.snapshot().time >= effectiveDuration
      ) {
        viewed.current = true;
        clock.end();
        command({ type: "pause" });
        trackPlayer("slide_viewed", {
          lesson_id: lessonId,
          slide_id: slide.slide_id,
          index,
          watch_ms: Math.round(clock.snapshot().watch),
          offline: !navigator.onLine,
        });
        persist();
      }

      if (event.data.type === "player_keydown") {
        if (event.data.code === "Space" || event.data.key === " ") {
          toggle();
        } else if (
          event.data.code === "ArrowRight" ||
          event.data.key === "ArrowRight"
        ) {
          seek(clock.snapshot().time + 1000);
        } else if (
          event.data.code === "ArrowLeft" ||
          event.data.key === "ArrowLeft"
        ) {
          seek(clock.snapshot().time - 1000);
        }
      } else if (event.data.type === "character_rendered") {
        trackCharacterRendered({
          speaker_key: event.data.speaker_key,
          character_version: event.data.character_version,
          rig_version: event.data.rig_version,
          expression: event.data.expression,
          offline: Boolean(event.data.offline),
          slide_id: event.data.slide_id,
        });
      } else if (event.data.type === "character_render_fallback") {
        trackCharacterRenderFallback({
          reason_code: event.data.reason_code,
          offline: Boolean(event.data.offline),
        });
      }
    };
    window.addEventListener("message", listener);
    return () => {
      clearInterval(timer);
      window.removeEventListener("message", listener);
    };
  }, [
    ready,
    clock,
    command,
    index,
    lessonId,
    slide,
    persist,
    frame,
    seek,
    toggle,
    effectiveDuration,
    cardsFor,
    openCard,
    initialTime,
    manifest.course_id,
    panel,
  ]);
  useEffect(() => {
    if (!playback.ended) return;
    const closing = cardsFor(false);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (closing) openCard(closing);
  }, [playback.ended, cardsFor, openCard]);
  // Stage contract: the Slide is laid out at 1280×720 and scaled uniformly to the frame,
  // so a narrow screen letterboxes the Slide instead of clipping or reflowing it.
  const hasStage = !!slideDocument.data;
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      if (w > 0) el.style.setProperty("--frame-scale", String(w / 1280));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasStage]);
  const slideFailed = !!slideDocument.error || assetError;
  const disabled = !ready || slideFailed || panel !== null;
  const hasVoiceOptions = manifest.slides.some(
    (slide) => slide.narration_status !== "disabled" || slide.narration_reason,
  );
  const bookmarkLabel = t(
    isBookmarked ? "player.bookmarked" : "player.bookmark",
  );
  const slideInfos = useMemo(
    () =>
      manifest.slides.map((s, i) => ({
        id: s.slide_id,
        label: (s.explanation || s.narration_text || `Slide ${i + 1}`).slice(
          0,
          90,
        ),
        durationMs: Math.max(
          s.duration_ms,
          s.narration?.duration_ms ?? 0,
          narratedDuration(s),
        ),
      })),
    [manifest.slides],
  );
  const lastSlide = index === manifest.slides.length - 1;
  const immersiveView: ImmersiveView = {
    title: manifest.title,
    lessonId,
    courseId: manifest.course_id,
    index,
    slides: slideInfos,
    playing: playback.playing,
    ended: playback.ended,
    timeMs: playback.time,
    durationMs: effectiveDuration,
    rate,
    captions: captionsVisible,
    muted,
    bookmarked: isBookmarked,
    autoAdvance,
    cardOpen: card !== null,
    fullscreenOnRotate,
    failed: slideFailed,
    disabled,
    offline: typeof navigator !== "undefined" && !navigator.onLine,
    reducedMotion,
    caption: slide.explanation || slide.narration_text || "",
  };
  const immersiveActions: ImmersiveActions = {
    toggle,
    pause,
    previous: () => {
      if (index === 0) return;
      pause();
      onNavigate(index - 1);
    },
    next: () => {
      if (lastSlide) return;
      pause();
      onNavigate(index + 1);
    },
    goTo: (i) => {
      pause();
      if (i !== index) onNavigate(i);
    },
    replay,
    cycleSpeed,
    toggleCaptions,
    toggleMute,
    toggleBookmark: () => void handleToggleBookmark(),
    setAutoAdvance: onAutoAdvance,
    setFullscreenOnRotate: onFullscreenOnRotate,
    exit: onExitImmersive,
  };
  return (
    <div
      className={immersive ? "player immersive" : "player"}
      role="region"
      aria-label="Lesson playback"
      tabIndex={0}
      aria-keyshortcuts="Space ArrowLeft ArrowRight"
      onKeyDown={(event) => {
        if (
          disabled ||
          (event.target instanceof HTMLElement &&
            event.target.closest("button, a, input, textarea, select"))
        )
          return;
        if (event.code === "Space") {
          event.preventDefault();
          toggle();
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          seek(
            clock.snapshot().time + (event.key === "ArrowRight" ? 1000 : -1000),
          );
        }
      }}
    >
      <PlayerHeader
        exitTo={exit}
        onExit={pause}
        exitLabel={t("player.exit")}
        exitAriaLabel="Exit lesson"
        course={courseContext}
        title={manifest.title}
        progressLabel="Lesson slides"
        value={index + 1}
        max={manifest.slides.length}
        countText={`Slide ${index + 1} of ${manifest.slides.length}`}
        companion={<PlayerCompanion immersive={immersive} />}
      />
      <p role="status" className="player-offline">
        {availableOffline(manifest.lesson_id)
          ? "Available offline"
          : "Offline download unavailable. Keep this lesson open or retry online."}
      </p>
      {pendingSync ? (
        <div role="status" className="player-sync-status">
          <p>Waiting to sync</p>
          <button
            className="duo-button quiet"
            onClick={() => {
              void synchronizeProgress(owner, lessonId)
                .then(() => {
                  setPendingSync(hasPendingSync(owner, lessonId));
                  setUnsaved(false);
                })
                .catch(() => {});
            }}
          >
            Retry sync
          </button>
        </div>
      ) : unsaved ? (
        <div role="status">
          <p>Position saved on this device only.</p>
          <button className="duo-button quiet" onClick={persist}>
            Retry saving position
          </button>
        </div>
      ) : null}
      <PanelLayout
        panel={
          panel === "Quick note" ? (
            <QuickNotePanel
              open={true}
              onClose={closePanel}
              sheetQuery={sheetBelow75rem}
              context={{
                source: "slide",
                courseId: manifest.course_id,
                lessonId,
                slideId: index,
                slideTitle: `Slide ${index + 1} · ${manifest.title || "Why the sky changes"}`,
                anchor: {
                  playbackMs: Math.round(clock.snapshot().time),
                  input: "typed",
                },
              }}
            />
          ) : (
            <ResponsivePanel
              title={panel ?? "Transcript"}
              open={panel !== null}
              onClose={closePanel}
              sheetQuery={sheetBelow75rem}
            >
              <p className="player-paused" role="status">
                <Icon name="info" />
                <span>Paused while a panel is open</span>
              </p>
              {panel === "Transcript" && (
                <div className="transcript-list" aria-label="Lesson transcript">
                  {manifest.slides.map((s, idx) => (
                    <div
                      key={s.slide_id}
                      className={`transcript-entry ${idx === index ? "active" : ""}`}
                    >
                      <b>Slide {idx + 1}. </b>
                      <span>{s.explanation || s.narration_text}</span>
                    </div>
                  ))}
                </div>
              )}
              {panel === "Ask tutor" && (
                <TutorChat
                  courseId={manifest.course_id}
                  lesson={{ lesson_id: lessonId, slide_index: index }}
                  embedded
                  contextLabel={`Slide ${index + 1} · ${manifest.title}`}
                  onClose={closePanel}
                  onReadTranscript={() => setPanel("Transcript")}
                />
              )}
              {panel === "Voice" && (
                <VoicePanel
                  lessonId={lessonId}
                  onChanged={() =>
                    void queryClient.invalidateQueries({
                      queryKey: ["lesson-manifest", owner, lessonId],
                    })
                  }
                />
              )}
            </ResponsivePanel>
          )
        }
      >
        {slideDocument.isPending && <p role="status">Loading slide…</p>}
        {slideFailed ? (
          <div
            className="stage-recovery"
            role="alert"
            aria-label="Slide load failure"
          >
            <span className="recovery-icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                width="40"
                height="40"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 3 2 20.5h20z" />
                <path d="M12 10v4.5M12 17.5h.01" />
              </svg>
            </span>
            <b className="recovery-title">This slide didn't load</b>
            <span className="help recovery-explanation">
              {assetError ||
              slideDocument.error?.message === "asset_unavailable" ||
              (slide.assets && slide.assets.length > 0)
                ? "A diagram asset is missing. Your place is saved."
                : "This slide is unavailable. Check your connection and retry. Your place is saved."}
            </span>
            <Cluster justify="center" className="stage-recovery-controls">
              <button
                className="duo-button secondary"
                type="button"
                onClick={() => {
                  trackPlayerRecovery("retry", "asset_unavailable");
                  setAssetError(false);
                  void slideDocument.refetch();
                }}
              >
                Retry slide
              </button>
              <button
                className="duo-button sec"
                type="button"
                onClick={() => {
                  trackPlayerRecovery("exit", "asset_unavailable");
                  pause();
                  void navigate({ to: exit });
                }}
              >
                Exit to path
              </button>
            </Cluster>
            <span className="help recovery-transcript-hint">
              Transcript for slide {index + 1} is still available below the
              frame.
            </span>
          </div>
        ) : (
          slideDocument.data && (
            <div className="stage-frame" ref={stageRef}>
              <SandboxFrame
                tabIndex={immersive ? -1 : undefined}
                ref={frame}
                title={`Slide ${index + 1}`}
                html={playerSlideDocument(
                  slideDocument.data,
                  manifest,
                  slide,
                  reducedMotion,
                  availableOffline(manifest.lesson_id),
                  typeof navigator !== "undefined" && !navigator.onLine,
                  undefined,
                  index,
                )}
                referrerPolicy="no-referrer"
                onLoad={() => {
                  heldWidget.current = null;
                  setReady(true);
                  onStart();
                  command({ type: "set_motion", reduced: reducedMotion });
                  command({ type: "rate", rate });
                  if (timelineTimes)
                    command({ type: "timeline_times", times: timelineTimes });
                  command({ type: "seek", time: clock.snapshot().time });
                  if (autoplay && !document.hidden && !panel) {
                    clock.play(performance.now());
                    command({ type: "play" });
                  } else command({ type: "pause" });
                  if (typeof navigator !== "undefined" && !navigator.onLine) {
                    persist();
                  }
                }}
              />
              {!immersive && (
                <button
                  id="immersive-enter"
                  data-testid="immersive-enter"
                  className="stage-expand"
                  type="button"
                  aria-label="Immersive mode"
                  title="Full screen"
                  disabled={panel !== null || slideFailed}
                  onClick={(e) => onEnterImmersive(e.detail === 0)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                  </svg>
                </button>
              )}
              {highlight && !immersive && <RegionOutline region={highlight} />}
            </div>
          )
        )}
        {hasSegmentNarration(slide) ? (
          <SegmentNarration
            key={slide.slide_id}
            lessonId={lessonId}
            slide={slide}
            rate={rate}
            muted={muted}
            captions={captionsVisible}
            masterPlaying={playback.playing}
            masterTime={playback.time}
            onPlaySync={() => {
              clock.play(performance.now());
              command({ type: "play" });
            }}
            onPauseSync={() => {
              clock.pause(performance.now());
              command({ type: "pause" });
            }}
            onEndedSync={() => {
              if (clock.snapshot().time >= slide.duration_ms) {
                clock.end();
                command({ type: "pause" });
                if (!viewed.current) {
                  viewed.current = true;
                  trackPlayer("slide_viewed", {
                    lesson_id: lessonId,
                    slide_id: slide.slide_id,
                    index,
                    watch_ms: Math.round(clock.snapshot().watch),
                    offline: !navigator.onLine,
                  });
                  persist();
                }
              }
            }}
            onRecovered={() =>
              void queryClient.invalidateQueries({
                queryKey: ["lesson-manifest", owner, lessonId],
              })
            }
          />
        ) : (
          <NarrationControl
            key={slide.slide_id}
            lessonId={lessonId}
            slide={slide}
            rate={rate}
            muted={muted}
            captions={captionsVisible}
            masterPlaying={playback.playing}
            masterTime={playback.time}
            onPlaySync={() => {
              clock.play(performance.now());
              command({ type: "play" });
            }}
            onPauseSync={() => {
              clock.pause(performance.now());
              command({ type: "pause" });
            }}
            onEndedSync={() => {
              if (clock.snapshot().time >= slide.duration_ms) {
                clock.end();
                command({ type: "pause" });
                if (!viewed.current) {
                  viewed.current = true;
                  trackPlayer("slide_viewed", {
                    lesson_id: lessonId,
                    slide_id: slide.slide_id,
                    index,
                    watch_ms: Math.round(clock.snapshot().watch),
                    offline: !navigator.onLine,
                  });
                  persist();
                }
              }
            }}
            onRecovered={() =>
              void queryClient.invalidateQueries({
                queryKey: ["lesson-manifest", owner, lessonId],
              })
            }
          />
        )}
        {captionsVisible && (
          <p className="slide-caption">
            {slide.explanation || slide.narration_text}
          </p>
        )}
        <p role="status" className="player-state">
          {slideFailed
            ? "Slide paused"
            : playback.ended
              ? "Slide ended. Continue when you’re ready."
              : checkpoint
                ? "Checkpoint reached"
                : playback.playing
                  ? "Playing"
                  : "Paused"}
        </p>
        <div
          className="player-audio"
          role="group"
          aria-label={t("player.audio_controls")}
        >
          <button
            type="button"
            className="duo-button quiet player-icon-btn"
            aria-label="Replay slide"
            title="Replay slide"
            disabled={disabled}
            onClick={replay}
          >
            <Icon name="replay" />
          </button>
          {!playback.ended && (
            <button
              type="button"
              className="duo-button quiet player-play"
              aria-label={playback.playing ? "Pause" : "Play"}
              title={playback.playing ? "Pause" : "Play"}
              disabled={disabled}
              onClick={toggle}
            >
              <Icon name={playback.playing ? "pause" : "play"} />
            </button>
          )}
          <div className="audio-timeline">
            <input
              className="audio-timeline-slider"
              type="range"
              min={0}
              max={effectiveDuration}
              step={100}
              value={Math.round(playback.time)}
              style={
                {
                  "--range-fill": `${(playback.time / Math.max(1, effectiveDuration)) * 100}%`,
                } as CSSProperties
              }
              aria-label="Slide time"
              aria-valuetext={`${(playback.time / 1000).toFixed(1)} of ${(effectiveDuration / 1000).toFixed(1)} seconds`}
              disabled={disabled}
              onChange={(event) => seek(Number(event.currentTarget.value))}
            />
            <span aria-hidden="true">
              {(playback.time / 1000).toFixed(1)} /{" "}
              {(effectiveDuration / 1000).toFixed(1)}s
            </span>
          </div>
          {!compactControls && (
            <button
              type="button"
              className="duo-button quiet player-icon-btn player-speed"
              aria-label={t("player.speed_value", { rate })}
              title={t("player.speed_tip")}
              disabled={disabled}
              onClick={cycleSpeed}
            >
              {rate}×
            </button>
          )}
          <button
            type="button"
            className="duo-button quiet player-icon-btn"
            aria-label={muted ? "Unmute narration" : "Mute narration"}
            title={muted ? "Unmute narration" : "Mute narration"}
            aria-pressed={muted}
            disabled={slideFailed}
            onClick={toggleMute}
          >
            <Icon name={muted ? "mute" : "volume"} />
          </button>
          {compactControls && (
            <PlayerOverflow
              rate={rate}
              speedDisabled={disabled}
              onChangeSpeed={cycleSpeed}
              onVoice={hasVoiceOptions ? () => openPanel("Voice") : undefined}
            />
          )}
        </div>
        <Cluster
          className="player-actions"
          align="stretch"
          aria-label="Lesson tools"
          role="group"
        >
          <button
            className={`duo-button quiet player-action tool-captions ${captionsVisible ? "on" : ""}`}
            type="button"
            aria-label={t("player.captions")}
            title={t("player.captions")}
            aria-pressed={captionsVisible}
            onClick={toggleCaptions}
          >
            <Icon name="captions" />
            <span>{t("player.captions")}</span>
          </button>
          <button
            className={`duo-button quiet player-action ${panel === "Transcript" ? "on" : ""}`}
            type="button"
            aria-label={t("player.transcript")}
            title={t("player.transcript")}
            aria-expanded={panel === "Transcript"}
            onClick={() => openPanel("Transcript")}
          >
            <Icon name="transcript" />
            <span>{t("player.transcript")}</span>
          </button>
          <button
            className={`duo-button quiet player-action ${isBookmarked ? "on" : ""}`}
            type="button"
            aria-label={bookmarkLabel}
            title={bookmarkLabel}
            aria-pressed={isBookmarked}
            onClick={handleToggleBookmark}
          >
            <Icon name="bookmark" />
            <span>{bookmarkLabel}</span>
          </button>
          {(
            [
              ["Ask tutor", "ask"],
              ["Quick note", "note"],
              ...(!compactControls && hasVoiceOptions
                ? ([["Voice", "microphone"]] as const)
                : []),
            ] as const
          ).map(([name, icon]) => (
            <button
              className={`duo-button quiet player-action ${panel === name ? "on" : ""}`}
              type="button"
              key={name}
              aria-label={name}
              title={name}
              aria-expanded={panel === name}
              onClick={() => openPanel(name)}
            >
              <Icon name={icon} />
              <span>{name}</span>
            </button>
          ))}
        </Cluster>
      </PanelLayout>
      <PlayerFooter>
        <button
          type="button"
          className="duo-button secondary player-prev"
          aria-label={t("player.previous")}
          title={t("player.previous")}
          onClick={() => {
            pause();
            onNavigate(index - 1);
          }}
          disabled={index === 0 || panel !== null}
        >
          <Icon name="back" />
          <span>{t("player.previous")}</span>
        </button>
        {slideFailed ? (
          <button
            type="button"
            disabled
            className="duo-button primary player-next"
          >
            Next · unavailable
          </button>
        ) : index === manifest.slides.length - 1 ? (
          <Link
            className="duo-button primary player-next"
            to="/lesson/$lessonId/test"
            params={{ lessonId }}
            aria-disabled={panel !== null || undefined}
            tabIndex={panel === null ? undefined : -1}
            onClick={(event) => {
              if (panel !== null) event.preventDefault();
              else pause();
            }}
          >
            Take lesson test
          </Link>
        ) : (
          <button
            type="button"
            className="duo-button primary player-next"
            onClick={() => {
              pause();
              onNavigate(index + 1);
            }}
            disabled={panel !== null}
          >
            Next
          </button>
        )}
      </PlayerFooter>
      {immersive && (
        <Suspense fallback={null}>
          <ImmersiveNotes
            view={immersiveView}
            actions={immersiveActions}
            highlight={highlight}
            slideTitle={`Slide ${index + 1} · ${manifest.title}`}
          >
            <ImmersiveLayer
              view={immersiveView}
              actions={immersiveActions}
              lastSlide={lastSlide}
              lessonId={lessonId}
            />
          </ImmersiveNotes>
        </Suspense>
      )}
      {card && (
        <InteractionCard
          key={card.checkpoint_id}
          card={card}
          courseId={manifest.course_id}
          lessonId={lessonId}
          onResume={resumeAfterCard}
          onClose={closeCard}
          returnFocus={cardReturnFocus}
        />
      )}
      {!immersive && <ToastHost placement="bottom" />}
    </div>
  );
}
